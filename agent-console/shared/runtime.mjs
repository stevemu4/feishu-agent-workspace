import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID,timingSafeEqual} from 'node:crypto';
import {fail,validate,REQUEST_ID,day} from './protocol.mjs';

export function redactor(env=process.env){
 const secrets=Object.entries(env).filter(([k,v])=>v&&/(SECRET|TOKEN|PASSWORD|API_KEY|PRIVATE_KEY|APP_KEY|ACCESS_KEY)/i.test(k)).flatMap(([,v])=>[String(v),JSON.stringify(String(v)).slice(1,-1)]).sort((a,b)=>b.length-a.length);
 return value=>{
  let s=typeof value==='string'?value:JSON.stringify(value);
  for(const secret of secrets) s=s.split(secret).join('[已脱敏]');
  return s.replace(/Bearer\s+[^\s"',;}]+/gi,'Bearer [已脱敏]').replace(/((?:api[_-]?key|app[_-]?secret|access[_-]?token|password)\s*[=:]\s*["']?)[^\s"',;&}]+/gi,'$1[已脱敏]').replace(/https?:\/\/[^\s"<>]+/g,'[链接已隐藏]');
 };
}
export function authorized(req,token){
 const a=Buffer.from(req.headers.authorization||''),b=Buffer.from('Bearer '+token);
 return !!token&&a.length===b.length&&timingSafeEqual(a,b);
}
export async function readBody(req,max=22*1024*1024){
 const chunks=[];let size=0;
 for await(const c of req){size+=c.length;if(size>max)fail('payload_too_large',413);chunks.push(c);}
 return Buffer.concat(chunks);
}
export function jsonBody(body){try{return JSON.parse(body.toString()||'{}');}catch{fail('invalid_json');}}
export function reply(res,status,data){
 res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));
}
export function atomic(file,value){fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});const temp=file+'.'+randomUUID()+'.tmp';fs.writeFileSync(temp,JSON.stringify(value),{mode:0o600});fs.renameSync(temp,file);}
export function load(file,fallback){try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(e){if(e.code==='ENOENT')return fallback;throw e;}}
export class Audit {
 constructor(directory,redact=redactor()){this.directory=directory;this.redact=redact;}
 append(row){fs.mkdirSync(this.directory,{recursive:true,mode:0o700});const file=path.join(this.directory,new Date().toISOString().slice(0,7)+'.jsonl');const fd=fs.openSync(file,'a',0o600);try{fs.writeSync(fd,this.redact({...row,at:new Date().toISOString()})+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
 list(limit=100){if(!fs.existsSync(this.directory))return [];return fs.readdirSync(this.directory).filter(n=>/^\d{4}-\d{2}\.jsonl$/.test(n)).sort().reverse().flatMap(n=>fs.readFileSync(path.join(this.directory,n),'utf8').trim().split('\n').filter(Boolean).reverse().map(s=>JSON.parse(s))).slice(0,limit);}
}
export class Jobs {
 constructor(directory,{ttl=30*60_000}={}){
  this.file=path.join(directory,'console-jobs.json');this.rows=load(this.file,{});this.results=new Map();this.ttl=ttl;this.active=0;
  let recovered=false;for(const row of Object.values(this.rows))if(['queued','run'].includes(row.state)){recovered=true;row.state='warn';row.error='服务已重启，请核验原任务后再重试';row.finishedAt=new Date().toISOString();}
  if(recovered)this.save();
  this.expiry=setInterval(()=>{for(const [id,r] of this.results)if(Date.now()-r.at>this.ttl)this.results.delete(id);},Math.min(this.ttl,60000));this.expiry.unref();
 }
 close(){clearInterval(this.expiry);this.results.clear();}
 save(){atomic(this.file,this.rows);}
 get(id){const row=this.rows[id];if(!row)fail('job_not_found',404);return row;}
 list(limit=100){return Object.values(this.rows).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,limit);}
 result(id){this.get(id);const r=this.results.get(id);if(!r||Date.now()-r.at>this.ttl){this.results.delete(id);fail('result_expired',410);}return r.value;}
 submit({requestId,action,args,execute,title,agentId}){
  if(!REQUEST_ID.test(requestId||''))fail('invalid_request_id');
  const hash=createHash('sha256').update(JSON.stringify({action,args})).digest('hex');
  const old=this.rows[requestId];if(old){if(old.hash!==hash)fail('request_id_conflict',409);return old;}
  if(this.active>=1)fail('agent_busy',409);
  const row={id:requestId,agentId,action,title:title||action,source:'操作台',preview:!!args.preview,state:'queued',createdAt:new Date().toISOString(),steps:[],hash};
  this.rows[requestId]=row;this.save();this.active++;
  const progress=(name,detail='')=>{for(const step of row.steps)if(step.state==='run')step.state='ok';row.steps.push({name,detail,state:'run'});this.save();};
  Promise.resolve().then(async()=>{
   row.state='run';this.save();const value=await execute({requestId,progress});
   this.results.set(requestId,{at:Date.now(),value:value??{text:'操作已完成'}});
   row.state='ok';row.steps.forEach(s=>s.state='ok');
  }).catch(e=>{row.state='warn';row.error=e?.publicMessage||'处理失败；请查看脱敏日志或原任务状态';row.steps.filter(s=>s.state==='run').forEach(s=>s.state='warn');}).finally(()=>{this.active--;row.finishedAt=new Date().toISOString();try{this.save();}catch{console.error('console_job_persistence_failed');}});
  return row;
 }
}
function multipart(body,contentType){
 const boundary=contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/)?.slice(1).find(Boolean);if(!boundary||boundary.length>100)fail('invalid_multipart');
 const marker=Buffer.from('--'+boundary),parts=[];let i=body.indexOf(marker);
 while(i>=0){const start=i+marker.length+2,end=body.indexOf(marker,start);if(end<0)break;parts.push(body.subarray(start,end-2));i=end;}
 let args,upload;
 for(const part of parts){const p=part.indexOf('\r\n\r\n');if(p<0)continue;const head=part.subarray(0,p).toString(),data=part.subarray(p+4);const name=head.match(/name="([^"]+)"/)?.[1];
  if(name==='args'){if(args)fail('duplicate_multipart_field');args=jsonBody(data);}else if(name==='file'){if(upload)fail('duplicate_multipart_field');const filename=path.basename(head.match(/filename="([^"]+)"/)?.[1]||'');if(!/\.(docx|pdf)$/i.test(filename))fail('unsupported_file');upload={filename,data};}else fail('unknown_multipart_field');
 }if(!args)fail('missing_args');return {args,upload};
}
export function startAdmin({id,adapter,port=Number(process.env.ADMIN_PORT),token=process.env.ADMIN_TOKEN,directory=path.resolve('data/console'),env=process.env}){
 if(!Number.isInteger(port)||port<0||port>65535||!token)return null;
 if(token.length<32)throw new Error('ADMIN_TOKEN must contain at least 32 characters');
 const redact=redactor({...env,ADMIN_TOKEN:token}),jobs=new Jobs(directory),audit=new Audit(path.join(directory,'audit'),redact);
 const server=http.createServer(async(req,res)=>{
  try{
   if(!authorized(req,token))fail('unauthorized',401);
   if(req.headers.origin)fail('browser_origin_forbidden',403);
   const url=new URL(req.url,'http://localhost');const route=url.pathname;const limit=Math.min(200,Math.max(1,Number(url.searchParams.get('limit'))||20));
   if(req.method==='GET'&&route==='/admin/status'){
    const base=await adapter.status();const rows=jobs.list(10000);
    const completed=rows.filter(r=>r.state==='ok'&&(adapter.countConsoleCompletion?.(r)??r.preview)&&r.finishedAt&&day(new Date(r.finishedAt))===day()).length;
    return reply(res,200,{version:1,id,...base,consoleCompletedToday:completed,pending:(base.pending||0)+jobs.active,state:base.state==='warn'?'warn':jobs.active?'run':base.state,observedAt:new Date().toISOString()});
   }
   if(req.method==='GET'&&route==='/admin/audit')return reply(res,200,{items:audit.list(limit)});
   if(req.method==='GET'&&route==='/admin/automations')return reply(res,200,{items:await adapter.automations()});
   if(req.method==='GET'&&route==='/admin/actions')return reply(res,200,{items:await adapter.actions()});
   if(req.method==='GET'&&route==='/admin/runs')return reply(res,200,{items:[...jobs.list(limit),...(await adapter.runs?.(limit)||[])].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,limit)});
   if(req.method==='GET'&&route==='/admin/config')return reply(res,200,await adapter.config());
   if(req.method==='GET'&&route==='/admin/resources')return reply(res,200,await adapter.resources?.()||{});
   const job=route.match(/^\/admin\/jobs\/([\w-]+)(\/result)?$/);
   if(req.method==='GET'&&job)return reply(res,200,job[2]?jobs.result(job[1]):jobs.get(job[1]));
   if(req.method==='POST'&&route==='/admin/redact'){const b=jsonBody(await readBody(req,2*1024*1024));return reply(res,200,{text:redact(String(b.text||''))});}
   if(req.method==='PUT'&&route==='/admin/config'){
    const args=jsonBody(await readBody(req,65536));const requestId=req.headers['x-request-id'];if(!REQUEST_ID.test(requestId||''))fail('invalid_request_id');if(args.confirm!==true)fail('confirmation_required',409);
    audit.append({agentId:id,action:'config',requestId:req.headers['x-request-id'],phase:'accepted',fields:Object.keys(args.values||{})});
    const value=await adapter.setConfig(args);audit.append({agentId:id,action:'config',requestId,phase:'completed'});return reply(res,200,value);
   }
   const match=route.match(/^\/admin\/actions\/([a-z][a-z0-9-]*)$/);
   if(req.method==='POST'&&match){
    const definition=(await adapter.actions()).find(a=>a.name===match[1]);if(!definition)fail('unknown_action',404);
    if(definition.available===false)fail('action_unavailable',409);
    const body=await readBody(req);const {args,upload}=(req.headers['content-type']||'').startsWith('multipart/form-data')?multipart(body,req.headers['content-type']):{args:jsonBody(body)};
    validate(definition.schema,args);if(!args.preview&&definition.requiresConfirmation&&args.confirm!==true)fail('confirmation_required',409);
    const requestId=req.headers['x-request-id'];if(!REQUEST_ID.test(requestId||''))fail('invalid_request_id');
    audit.append({agentId:id,action:match[1],requestId,phase:'accepted',preview:!!args.preview,fields:Object.keys(args)});
    const row=jobs.submit({requestId,action:match[1],args:{...args,...(upload?{fileHash:createHash('sha256').update(upload.data).digest('hex')}: {})},title:definition.label,agentId:id,
      execute:async ctx=>{try{const result=await adapter.execute(match[1],args,{...ctx,upload});audit.append({agentId:id,action:match[1],requestId,phase:'completed'});return result;}catch(e){audit.append({agentId:id,action:match[1],requestId,phase:'failed'});throw e;}}});
    return reply(res,202,{jobId:row.id,state:row.state});
   }
   fail('not_found',404);
  }catch(e){if(!res.headersSent)reply(res,e.status||500,{error:e.status?e.code:'internal_error'});else res.end();}
 });
 server.requestTimeout=30000;server.headersTimeout=10000;
 server.on('close',()=>jobs.close());
 server.on('error',()=>console.error('console_admin_listener_unavailable'));
 server.listen(port,'127.0.0.1');return {server,jobs};
}
