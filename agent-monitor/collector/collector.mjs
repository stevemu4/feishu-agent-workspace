import {dailyAlerts,contractAlerts,meetingAlerts} from './task-alerts.mjs';
import {projectAlerts} from './project-alerts.mjs';
import {collectResources} from './resources.mjs';
import fs from 'node:fs';
import {syncArchives,folders,ledgers} from './usage-archive.mjs';
import {sign} from 'node:crypto';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=process.env.AGENT_ROOT||'/path/to/feishu-agents';
const services={'com.fiora.meeting-minutes-agent':'feishu-meeting-minutes.service','com.fiora.consumer-daily-bot':'feishu-consumer-daily.service','com.fiora.project-progress-agent':'feishu-project-management.service','com.fiora.contract-review-bot':'feishu-contract-review.service'};
function serviceStatus(label){if(process.platform!=='linux')return execFileSync('/bin/launchctl',['print',`gui/${process.getuid()}/${label}`],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']});if(!services[label])throw Error('unknown_service');return execFileSync('/usr/bin/systemctl',['show',services[label],'--property=ActiveState,MainPID'],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']});}
export function parseServiceStatus(status){return {running:/(?:^|\n)(?:ActiveState=active|\s*state = running)(?:\n|$)/.test(status),pid:Number(status.match(/(?:MainPID=|\bpid = )(\d+)/)?.[1])};}
export const asTime=v=>{const t=typeof v==='number'?v:Date.parse(v);return Number.isFinite(t)&&t>0?t:null};
function json(file){return JSON.parse(fs.readFileSync(file,'utf8'))}
function running(label){try{return parseServiceStatus(serviceStatus(label)).running}catch{return false}}
function initial(id,label,taskScope){const r=running(label);return {id,running:r,health:r?'limited':'down',connection:'unknown',pending:null,attention:null,lastSuccessAt:null,lastSuccessDate:null,taskScope,dataReadable:false,usage:null}}
// Never spread an unbounded array into Math.max: ~120k+ items throw RangeError.
export const maxOf=values=>{let m=-Infinity;for(const v of values)if(v>m)m=v;return m;};
export function usageSummary(u){
 const keys=['calls','failures','lowerCny','upperCny','unpriced'];
 // Mirror the server's validUsage: one bad usage block must not get the whole heartbeat rejected.
 const int=v=>Number.isSafeInteger(v)&&v>=0;
 if(!u||![u.calls,u.failures,u.unpriced].every(int)||u.unpriced>u.calls||u.failures>u.calls||![u.lowerCny,u.upperCny].every(v=>Number.isFinite(v)&&v>=0)||u.upperCny<u.lowerCny)return null;
 const result=Object.fromEntries(keys.map(k=>[k,u[k]]));
 const reasons=['failed','provider','model','expired','missing','other'];
 if(u.unpricedReasons&&reasons.every(k=>int(u.unpricedReasons[k]))&&reasons.reduce((sum,k)=>sum+u.unpricedReasons[k],0)===u.unpriced){
  result.unpricedReasons=Object.fromEntries(reasons.map(k=>[k,u.unpricedReasons[k]]));
 }
 const counts=['inputTokens','outputTokens','cacheHitTokens'];const validDate=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
 if(counts.every(k=>int(u[k]))&&u.cacheHitTokens<=u.inputTokens&&[u.from,u.to,u.pricingSnapshot].every(validDate)&&u.from<=u.to&&u.kinds&&typeof u.kinds==='object'){
  const modelCalls=(u.kinds.chat??0)+(u.kinds.responses??0),searchCalls=u.kinds.search??0,fetchCalls=u.kinds.fetch??0,otherCalls=u.calls-modelCalls-searchCalls-fetchCalls;
  if([modelCalls,searchCalls,fetchCalls,otherCalls].every(n=>Number.isSafeInteger(n)&&n>=0))result.details={from:u.from,to:u.to,pricingSnapshot:u.pricingSnapshot,...Object.fromEntries(counts.map(k=>[k,u[k]])),modelCalls,searchCalls,fetchCalls,otherCalls};
 }
 return result;
}
export function applyRuntime(agent,snapshot,{pid,now=Date.now()}){
 if(!agent.running||snapshot?.version!==1||snapshot.pid!==pid||!Number.isSafeInteger(snapshot.observedAt)||now-snapshot.observedAt>60000||snapshot.observedAt>now+5000)return;
 if(!['connected','disconnected','unknown'].includes(snapshot.connection))return;
 agent.connection=snapshot.connection;
 agent.usage=usageSummary(snapshot.usage);
 if(agent.usage&&Number.isSafeInteger(snapshot.meteredSince)&&snapshot.meteredSince>0)agent.usage.meteredSince=snapshot.meteredSince;
 if(agent.connection==='disconnected'||agent.attention||!agent.dataReadable)agent.health='attention';
 else if(agent.connection==='connected')agent.health='healthy';
}
function readRuntime(agent,dir,label){try{
 const {pid}=parseServiceStatus(serviceStatus(label));
 applyRuntime(agent,json(path.join(dir,'data/monitor-runtime.json')),{pid});
}catch{ /* Optional telemetry unavailable. Preserve the unknown state. */ }}
export function activitySummary(rows,kind,timeKey){
 const times=rows.map(x=>asTime(x[timeKey])).filter(Boolean);
 return {kind,count:rows.length,lastAt:times.length?maxOf(times):null};
}
export function summarizeMeeting(state,privateOnly){
 if(state?.version!==1||!state.jobs||Array.isArray(state.jobs)||typeof state.jobs!=='object')throw Error('invalid_state');
 const rows=Object.values(state.jobs).filter(j=>!!j.privateReply===privateOnly && !(j.status==='failed' && (j.deliveryRejected || j.review?.received===false) && asTime(j.resolvedAt)));
 if(rows.some(j=>!['queued','processing','waiting','ready','sending','uncertain','sent','failed'].includes(j.status)))throw Error('invalid_job');
 const reports=rows.filter(j=>j.status==='sent'&&j.outcome==='report');
 const times=reports.map(j=>asTime(j.completedAt)).filter(Boolean);
 const lastSuccessAt=times.length?maxOf(times):null;
 const taskAlerts=meetingAlerts(rows);
 return {...(taskAlerts.length?{taskAlerts}:{}),pending:rows.filter(j=>['queued','processing','waiting','ready','sending'].includes(j.status)).length,attention:rows.filter(j=>['uncertain','failed'].includes(j.status)).length,lastSuccessAt,dataReadable:true,activity:{kind:'meetings',count:reports.length,lastAt:lastSuccessAt}};
}
// Same rule as applyRuntime: healthy only when ok, connected and nothing needs attention.
export function consumerHealth(running,h){
 const attention=Number.isSafeInteger(h?.jobsNeedingAttention)&&h.jobsNeedingAttention>=0?h.jobsNeedingAttention:null;
 const schedule=typeof h?.dailyTime==='string'&&/^(?:0[0-9]|1[01]):[0-5][0-9]$/.test(h.dailyTime)
   ?{dailyTime:h.dailyTime}:h?.dailyScheduleIssue||h?.dailyTime?{dailyScheduleInvalid:true}:{};
 return {...schedule,connection:h?.wsConnected?'connected':'disconnected',attention,health:!running?'down':h?.ok&&h.wsConnected&&!attention&&!schedule.dailyScheduleInvalid?'healthy':'attention'};
}
// The server rejects the whole packet if any count exceeds this; clamp instead of losing all four agents.
export const COUNT_LIMIT=100000;
export function clampCounts(packet){
 for(const a of packet.agents){for(const k of ['pending','attention'])if(typeof a[k]==='number')a[k]=Math.min(a[k],COUNT_LIMIT);if(a.activity)a.activity.count=Math.min(a.activity.count,COUNT_LIMIT);}
 while(Buffer.byteLength(JSON.stringify(packet))>16000){
  const history=packet.agents.find(a=>a.projectHistory?.length);
  if(history){history.projectHistory.pop();continue;}
  const largest=packet.agents.filter(a=>a.taskAlerts?.length).sort((a,b)=>b.taskAlerts.length-a.taskAlerts.length)[0];
  if(!largest)break;
  largest.taskAlerts.pop();
 }
 return packet;
}
export function reviewActivity(rows){
 const seen=new Set();
 return activitySummary(rows.filter(row=>{
  if(row.status!=='summarized')return false;
  if(!row.messageId)return true;
  if(seen.has(row.messageId))return false;
  seen.add(row.messageId);return true;
 }),'reviews','createdAt');
}
export function contractNeedsAttention(job){
 return ['failed','needs_review'].includes(job.status)||['failed_notified','failure','unparsed'].includes(job.outcome)||job.archive?.degraded===true;
}
export async function collect(){
 const consumer=initial('consumer','com.fiora.consumer-daily-bot','daily');
 try{const r=await fetch('http://127.0.0.1:8766/healthz',{signal:AbortSignal.timeout(4000),redirect:'error'});Object.assign(consumer,consumerHealth(consumer.running,await r.json()));}catch{if(consumer.running)consumer.health='attention'}
 try{const entries=Object.entries(json(path.join(root,folders.consumer,'runtime/report-jobs.json')).jobs);
 const daily=dailyAlerts(entries);
 consumer.attention=Math.max(consumer.attention??0,daily.count);
 if(daily.count){consumer.taskAlerts=daily.alerts;if(consumer.running)consumer.health='attention';}
 const rows=entries.map(([,j])=>j).filter(x=>x.kind==='daily');consumer.pending=rows.filter(x=>!['sent','expired','needs_review','delivery_uncertain','not_received'].includes(x.status)).length;const last=rows.filter(x=>x.status==='sent'&&asTime(x.deliveredAt)).sort((a,b)=>asTime(b.deliveredAt)-asTime(a.deliveredAt))[0];consumer.lastSuccessAt=asTime(last?.deliveredAt);consumer.lastSuccessDate=last?.date??null;consumer.dataReadable=true;}catch{consumer.health=consumer.running?'attention':'down'}
 try{consumer.usage=usageSummary(await(await fetch('http://127.0.0.1:8766/usage',{signal:AbortSignal.timeout(4000),redirect:'error'})).json());}catch{ /* Optional telemetry unavailable. Preserve the unknown state. */ }
 const project=initial('project','com.fiora.project-progress-agent','summary');
 try{let entries=[];
 try {entries=json(path.join(root,folders.project,'data/daily-summary-retries.json')).entries;} catch(error){if(error.code!=='ENOENT')throw error;}
 if(!entries.length && !fs.existsSync(path.join(root,folders.project,'data/feishu-store.json')))throw Error('project_index_unavailable');
 Object.assign(project,projectAlerts(entries,path.join(root,folders.project)));project.dataReadable=true;if(project.attention&&project.running)project.health='attention';}catch{if(project.running)project.health='attention'}
 // Extract only a delivery timestamp from bounded logs; never upload raw log lines.
 try{const file=path.join(root,folders.project,'logs/launchd.out.log');const fd=fs.openSync(file,'r');try{const size=fs.fstatSync(fd).size;const buf=Buffer.alloc(Math.min(size,1024*1024));fs.readSync(fd,buf,0,buf.length,Math.max(0,size-buf.length));for(const line of buf.toString().split('\n').reverse()){if(!line.includes('daily_summary_delivered'))continue;try{const x=JSON.parse(line);if(x.status==='daily_summary_delivered'&&asTime(x.completedAt)){project.lastSuccessAt=asTime(x.completedAt);break}}catch{continue;}}}finally{fs.closeSync(fd)}}catch{ /* Optional telemetry unavailable. Preserve the unknown state. */ }
 try{const archive=json(path.join(root,folders.project,'data/message-archive.json'));project.activity=activitySummary(Object.values(archive.messages),'messages','sentAt');const times=Object.values(archive.dailySummaryRuns).map(x=>asTime(x.completedAt)).filter(Boolean);if(times.length)project.lastSuccessAt=Math.max(project.lastSuccessAt??0,maxOf(times));}catch{ /* Optional telemetry unavailable. Preserve the unknown state. */ }
 readRuntime(project,path.join(root,folders.project),'com.fiora.project-progress-agent');
 const contract=initial('contract','com.fiora.contract-review-bot','queue');
 try{const dir=path.join(root,folders.contract,'data/review-jobs');const jobs=fs.readdirSync(dir).filter(f=>f.endsWith('.json')).map(f=>json(path.join(dir,f)));const alerts=contractAlerts(jobs.filter(contractNeedsAttention));if(alerts.length)contract.taskAlerts=alerts;contract.pending=jobs.filter(x=>['pending','running'].includes(x.status)).length;contract.attention=jobs.filter(contractNeedsAttention).length;const times=jobs.filter(x=>x.status==='done'&&x.outcome==='delivered').map(x=>asTime(x.updatedAt)).filter(Boolean);contract.lastSuccessAt=times.length?maxOf(times):null;contract.dataReadable=true;if(contract.attention&&contract.running)contract.health='attention';}catch{if(contract.running)contract.health='attention'}
 try{const rows=fs.readFileSync(path.join(root,folders.contract,'data/records.jsonl'),'utf8').split('\n').filter(Boolean).map(x=>JSON.parse(x));contract.activity=reviewActivity(rows);}catch{ /* Optional telemetry unavailable. Preserve the unknown state. */ }
 readRuntime(contract,path.join(root,folders.contract),'com.fiora.contract-review-bot');
 const meeting=initial('meeting','com.fiora.meeting-minutes-agent','summary');
 try{
  const dir=path.join(root,folders.meeting);
  const health=json(path.join(dir,'data/health.json'));
  const checked=asTime(health.checkedAt);
  if(!['private','group'].includes(health.deliveryMode)||!checked||Date.now()-checked>60000||checked>Date.now()+5000)throw Error('stale_mode');
  Object.assign(meeting,summarizeMeeting(json(path.join(dir,'data/state.json')),health.deliveryMode==='private'));
  meeting.deliveryMode=health.deliveryMode;
  // Like project/contract: failures stay visible even if the runtime snapshot is stale.
  if(meeting.attention&&meeting.running)meeting.health='attention';
  readRuntime(meeting,dir,'com.fiora.meeting-minutes-agent');
 }catch{meeting.dataReadable=false;meeting.health=meeting.running?'attention':'down';}
 const resources=await collectResources();
 const agents=[consumer,project,contract,meeting],observedAt=Date.now();
 return clampCounts({observedAt,agents,...(resources?{resources}:{})});
}
export function checkLayout(){
 if((process.env.AGENT_LAYOUT??'legacy')==='legacy')return;
 if(!process.env.AGENT_ROOT||!path.isAbsolute(root))throw Error('absolute_agent_root_required');
 for(const [id,dir] of Object.entries(ledgers)){
  const location=path.join(root,dir);
  if(!fs.statSync(location,{throwIfNoEntry:false})?.isDirectory())throw Error('missing_ledger_directory_'+id);
  fs.accessSync(location,fs.constants.R_OK|fs.constants.X_OK);
 }
}
export async function publish(config){
 checkLayout();
 const u=new URL(config.url);if(u.origin!=='https://monitor.auspex-ai.cn'||u.pathname!=='/api/heartbeat'||u.search||u.hash||u.username||u.password)throw new Error('invalid_destination');
 const keyFile=path.join(path.dirname(fileURLToPath(import.meta.url)),'auspex-signing-key.pem');if(fs.statSync(keyFile).mode&0o077)throw new Error('config_permissions');const key=fs.readFileSync(keyFile);
 const packet=await collect();const body=JSON.stringify(packet);const signature=sign(null,Buffer.from('auspex-agent-monitor:v1\n'+body),key).toString('base64url');
 // Heartbeat and usage archive are independent: a rejected heartbeat must not also stop cost archiving.
 let result,heartbeatError=null;
 try{const res=await fetch(u,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json','X-Agent-Signature':signature},body,signal:AbortSignal.timeout(20000)});
  if(!res.ok)throw new Error(`upload_http_${res.status}`);result=await res.json();if(!result.ok)throw new Error('upload_not_accepted');
  // ok:true with an older observedAt means the server kept a newer state (e.g. clock went backwards).
  if(result.observedAt!==packet.observedAt)console.error(JSON.stringify({at:new Date().toISOString(),status:'heartbeat_not_newest',observedAt:packet.observedAt,serverObservedAt:result.observedAt}));
 }catch(e){heartbeatError=e;}
 try{const archive=await syncArchives({root,key,stateFile:path.join(path.dirname(fileURLToPath(import.meta.url)),'usage-sync-state.json'),url:new URL('/api/usage/archive',u).href});console.log(JSON.stringify({at:new Date().toISOString(),status:'usage_archived',...archive}));}
 catch(e){console.error(JSON.stringify({at:new Date().toISOString(),status:'usage_archive_failed',failed:e.failed??[],...(e.result??{})}));}
 if(heartbeatError)throw heartbeatError;
 return result;
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 if(process.argv.includes('--snapshot')){checkLayout();console.log(JSON.stringify(await collect()));}
 else{try{const configFile=path.join(path.dirname(fileURLToPath(import.meta.url)),'private-config.json');const stat=fs.statSync(configFile);if(stat.mode&0o077)throw new Error('config_permissions');await publish(json(configFile));console.log(JSON.stringify({at:new Date().toISOString(),status:'uploaded'}));}catch(e){console.error(JSON.stringify({at:new Date().toISOString(),status:'failed',code:/^(upload_http_\d+|invalid_destination|missing_access|config_permissions|upload_not_accepted)$/.test(e.message)?e.message:'collector_error'}));process.exitCode=1}}
}
