import fs from 'node:fs';
import path from 'node:path';
import {createHash,sign} from 'node:crypto';
export const day=(ms=Date.now())=>new Date(ms+8*3600000).toISOString().slice(0,10);
const sources={meeting:'meeting-minutes/data/api-usage',consumer:'消费日报代码库/runtime/usage',project:'项目管理代码库/data/api-usage',contract:'合同审阅代码库/data/api-usage'};
const n=v=>Number.isFinite(v)&&v>=0?v:0;
export function buildArchives(root,now=Date.now()){
 const archives=[],errors=[];
 for(const [agent,relative] of Object.entries(sources))try{
  const dir=path.join(root,relative),names=fs.readdirSync(dir).filter(f=>/^20\d{2}-\d{2}-\d{2}\.jsonl$/.test(f)&&f.slice(0,10)<=day(now)).sort();
  let since;try{since=JSON.parse(fs.readFileSync(path.join(dir,'started.json'),'utf8')).at;}catch(e){if(e.code!=='ENOENT')throw e;}
  const daily=[];
  for(const file of names){const date=file.slice(0,10),text=fs.readFileSync(path.join(dir,file),'utf8');
   // A concurrent append may not have completed its line yet: retry next minute.
   if(text&&!text.endsWith('\n'))throw Error('incomplete_ledger');
   const u={calls:0,failures:0,unpriced:0,lowerCny:0,upperCny:0,details:{from:date,to:date,pricingSnapshot:'2000-01-01',inputTokens:0,outputTokens:0,cacheHitTokens:0,modelCalls:0,searchCalls:0,fetchCalls:0,otherCalls:0}};
   for(const line of text.split('\n').filter(Boolean)){const row=JSON.parse(line);
    if(!Number.isSafeInteger(row.at)||row.at<=0||day(row.at)!==date)throw Error('invalid_ledger');
    since=Math.min(since||row.at,row.at);u.calls++;if(!row.ok)u.failures++;
    const d=u.details;d.inputTokens+=n(row.usage?.prompt_tokens);d.outputTokens+=n(row.usage?.completion_tokens);d.cacheHitTokens+=n(row.usage?.prompt_cache_hit_tokens??row.usage?.prompt_tokens_details?.cached_tokens);
    d[['chat','responses'].includes(row.kind)?'modelCalls':row.kind==='search'?'searchCalls':row.kind==='fetch'?'fetchCalls':'otherCalls']++;
    if(row.estimate?.lower==null||row.estimate?.upper==null)u.unpriced++;else{if(!Number.isFinite(row.estimate.lower)||row.estimate.lower<0||!Number.isFinite(row.estimate.upper)||row.estimate.upper<row.estimate.lower)throw Error('invalid_estimate');u.lowerCny+=row.estimate.lower;u.upperCny+=row.estimate.upper;}
    if(/^20\d{2}-\d{2}-\d{2}$/.test(row.pricingSnapshot)&&row.pricingSnapshot>d.pricingSnapshot)d.pricingSnapshot=row.pricingSnapshot;
   }
   daily.push({date,usage:u});
  }
  if(!Number.isSafeInteger(since)||since<=0||since>now)throw Error('missing_start');
  // Upload every month, including empty summaries of available files. This is not proof of zero calls:
  // files may have been lost before upload. The API/UI explicitly mark completeness unverified.
  const months=[];for(let m=day(since).slice(0,7);m<=day(now).slice(0,7);m=new Date(Date.UTC(Number(m.slice(0,4)),Number(m.slice(5,7)),1)).toISOString().slice(0,7))months.push(m);
  for(const m of new Set(daily.map(d=>d.date.slice(0,7))))if(!months.includes(m))months.push(m);
  for(const month of months.sort())archives.push({version:1,agent,month,meteredSince:since,through:month===day(now).slice(0,7)?day(now):new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).toISOString().slice(0,10),days:daily.filter(d=>d.date.startsWith(month))});
 }catch{errors.push(agent);}
 return {archives,errors};
}
export async function syncArchives({root,key,stateFile,url,now=Date.now(),fetchImpl=fetch,maxUploads=6,budgetMs=40000,clock=Date.now}){
 const endpoint=new URL(url);if(endpoint.origin!=='https://monitor.auspex-ai.cn'||endpoint.pathname!=='/api/usage/archive'||endpoint.search||endpoint.hash||endpoint.username||endpoint.password)throw Error('invalid_destination');
 const {archives,errors}=buildArchives(root,now);let state={};try{state=JSON.parse(fs.readFileSync(stateFile,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
 const save=()=>{const tmp=stateFile+'.'+process.pid+'.tmp';fs.writeFileSync(tmp,JSON.stringify(state),{mode:0o600});fs.renameSync(tmp,stateFile);};
 let uploaded=0,pending=0;const failed=[],backoff=[],started=clock();
 // Rotate agents and persist the last attempt, including transient failures. When the time budget
 // expires, the next run starts after that attempt instead of retrying the same head forever.
 // Rejected months retain exponential backoff; temporary failures remain eligible next run.
 const queues=new Map();
 for(const row of archives){const id=row.agent+'/'+row.month,hash=createHash('sha256').update(JSON.stringify(row)).digest('hex'),previous=state[id];
  if(previous?.hash===hash&&now-previous.at<86400000)continue;
  if(previous?.failHash===hash&&now-previous.failAt<Math.min(21600000,300000*2**Math.max(0,(previous.fails??1)-1))){backoff.push(id);continue;}
  if(!queues.has(row.agent))queues.set(row.agent,[]);queues.get(row.agent).push({row,id,hash});
 }
 for(const q of queues.values())q.sort((a,b)=>b.row.month.localeCompare(a.row.month));
 const order=[];for(let i=0;[...queues.values()].some(q=>i<q.length);i++)for(const q of queues.values())if(i<q.length)order.push(q[i]);
 const cursor=order.findIndex(x=>x.id===state.__scheduler?.lastAttempt);
 const rotated=cursor<0?order:[...order.slice(cursor+1),...order.slice(0,cursor+1)];
 for(const {row,id,hash} of rotated){
  // The budget bounds the whole run, including the request in flight, so the next heartbeat stays on time.
  const remaining=budgetMs-(clock()-started);
  if(uploaded+failed.length>=maxUploads||remaining<1000){pending++;continue;}
  const body=JSON.stringify({...row,observedAt:Date.now()}),signature=sign(null,Buffer.from('agent-monitor-usage:v1\n'+body),key).toString('base64url');
  let code=null,permanent=false;
  try{const response=await fetchImpl(endpoint,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json','X-Agent-Signature':signature},body,signal:AbortSignal.timeout(Math.min(20000,remaining))});
   let reply=null;try{reply=await response.json();}catch{}
   if(!response.ok||!reply?.ok){code=typeof reply?.error==='string'&&/^[a-z_]{1,40}$/.test(reply.error)?reply.error:'http_'+(response.status??'error');permanent=response.status>=400&&response.status<500;}
  }catch{code='network_error';}
  state.__scheduler={lastAttempt:id};
  // A 503 can be object-specific. Isolate it and continue within the bounded request/time budget.
  if(code&&!permanent){failed.push({id,code});save();continue;}
  if(code){const p=state[id]??{};state[id]={...p,failHash:hash,failAt:now,fails:p.failHash===hash?(p.fails??1)+1:1};failed.push({id,code});save();continue;}
  state[id]={hash,at:now};uploaded++;save();
 }
 const result={uploaded,pending,backoff,unreadableAgents:errors};
 if(failed.length){const e=Error('archive_upload_failed');e.failed=failed;e.result=result;throw e;}
 return result;
}
