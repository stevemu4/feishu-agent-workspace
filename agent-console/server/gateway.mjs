import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {webProjectReader} from './web-projects.mjs';
import {fileURLToPath} from 'node:url';
import {AGENTS,fail,REQUEST_ID} from '../shared/protocol.mjs';
import {Audit,Jobs,authorized,readBody,jsonBody,reply,redactor,load} from '../shared/runtime.mjs';
const exec=promisify(execFile);
export async function systemInfo(unit){
 const {stdout}=await exec('/usr/bin/systemctl',['show',unit,'--property=ActiveState,MainPID,NRestarts,ActiveEnterTimestamp,MemoryCurrent'],{timeout:3000,maxBuffer:16384});
 return Object.fromEntries(stdout.trim().split('\n').map(s=>s.split(/=(.*)/s).slice(0,2)));
}
export function createGateway({token,agents,directory,port=8790,demo=false,canRestart=false,system=systemInfo,execCommand=exec,webProjects=webProjectReader()}){
 if(!token||token.length<32)throw new Error('GATEWAY_TOKEN must contain at least 32 characters');
 if(agents.some(a=>!AGENTS.some(x=>x.id===a.id&&x.unit===a.unit)||!Number.isInteger(a.port)||a.port<1024||a.port>65535||!a.token||a.token.length<32))throw new Error('invalid_agent_registry');
 const redact=redactor({GATEWAY_TOKEN:token,...Object.fromEntries(agents.map(a=>[a.id+'_TOKEN',a.token]))});
 const audit=new Audit(path.join(directory,'audit'),redact),restarts=new Jobs(path.join(directory,'restart-jobs'));
 async function call(agent,route,method='GET',body,headers={}){
  const r=await fetch(`http://127.0.0.1:${agent.port}${route}`,{method,headers:{Authorization:'Bearer '+agent.token,...headers},body,redirect:'error',signal:AbortSignal.timeout(method==='GET'?4000:10000)});
  const bytes=await r.arrayBuffer();if(bytes.byteLength>4*1024*1024)fail('upstream_response_too_large',502);
  let data;try{data=JSON.parse(Buffer.from(bytes).toString());}catch{fail('invalid_upstream_response',502);}return {status:r.status,data};
 }
 async function overviewAgent(agent){
  try{
   const [s,a,systemd]=await Promise.all([call(agent,'/admin/status'),call(agent,'/admin/automations'),system(agent.unit).catch(()=>null)]);
   if(s.status!==200||a.status!==200)throw Error();
   return {...AGENTS.find(x=>x.id===agent.id),...s.data,automations:a.data.items,systemd,reachable:true,canRestart,connection:s.data.connection||'unknown'};
  }catch{
   const systemd=await system(agent.unit).catch(()=>null);
   return {...AGENTS.find(x=>x.id===agent.id),state:systemd?.ActiveState==='inactive'||systemd?.ActiveState==='failed'?'off':'warn',headline:'管理接口不可用',detail:'状态未知，请检查服务或管理端口',connection:'unknown',reachable:false,canRestart,systemd,automations:[],todayCompleted:null,pending:null};
  }
 }
 const server=http.createServer(async(req,res)=>{
  try{
   if(!authorized(req,token))fail('unauthorized',401);
   if(req.headers.origin)fail('browser_origin_forbidden',403);
   const u=new URL(req.url,'http://localhost'),p=u.pathname;
   const limit=Math.min(200,Math.max(1,Number(u.searchParams.get('limit'))||100));
   if(p==='/web-projects'){
    if(req.method!=='GET')fail('method_not_allowed',405);
    if(u.search)fail('invalid_query');
    if(demo)return reply(res,200,{version:1,observedAt:new Date().toISOString(),projects:[]});
    return reply(res,200,await webProjects());
   }
   if(req.method==='GET'&&p==='/overview'){
    const rows=await Promise.all(agents.map(overviewAgent));
    return reply(res,200,{version:1,demo,observedAt:new Date().toISOString(),agents:rows,server:{hostname:os.hostname(),cores:os.cpus().length,memoryGB:Math.round(os.totalmem()/1024**3),uptimeSeconds:os.uptime()},stats:{running:rows.filter(a=>a.state==='run').length,queued:rows.reduce((s,a)=>s+(a.pending||0),0),attention:rows.filter(a=>['warn','off'].includes(a.state)).length,completed:rows.reduce((s,a)=>s+(a.todayCompleted||0)+(a.consoleCompletedToday||0),0)}});
   }
   if(req.method==='GET'&&p==='/audit'){
    const receipts=await Promise.all(agents.map(async a=>{try{return (await call(a,'/admin/audit?limit='+limit)).data.items||[];}catch{return [];}}));
    return reply(res,200,{items:[...audit.list(limit),...receipts.flat()].sort((a,b)=>b.at.localeCompare(a.at)).slice(0,limit)});
   }
   const restartJob=p.match(/^\/restart-jobs\/([\w-]+)$/);if(req.method==='GET'&&restartJob)return reply(res,200,restarts.get(restartJob[1]));
   if(req.method==='GET'&&p==='/runs'){
    const values=await Promise.all(agents.map(async a=>{try{const r=await call(a,'/admin/runs?limit='+limit);return (r.data.items||[]).map(x=>({...x,agentId:a.id}));}catch{return [];}}));
    return reply(res,200,{items:values.flat().sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,limit)});
   }
   const m=p.match(/^\/agents\/([a-z]+)(.*)$/);if(!m)fail('not_found',404);
   const agent=agents.find(a=>a.id===m[1]);if(!agent)fail('unknown_agent',404);
   if(req.method==='GET'&&!m[2])return reply(res,200,await overviewAgent(agent));
   if(req.method==='GET'&&m[2]==='/logs'){
    const lines=Math.min(500,Math.max(1,Number(u.searchParams.get('lines'))||100));const level=u.searchParams.get('level')||'all';
    if(!['all','warn','error'].includes(level))fail('invalid_level');
    const since=u.searchParams.get('since');if(since&&!/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(since))fail('invalid_since');
    if(demo)return reply(res,200,{text:'[演示环境] 管理接口已连接\n[演示环境] 本地任务就绪；不会调用飞书或模型',redacted:true});
    const args=['--unit='+agent.unit,'--lines='+lines,'--no-pager','--output=cat'];if(since)args.push('--since='+since);if(level!=='all')args.push('--priority='+ (level==='warn'?'warning':'err'));
    const {stdout}=await execCommand('/usr/bin/sudo',['-n','/usr/local/libexec/agent-console-journal',agent.unit,String(lines),level,since||'-'],{timeout:4000,maxBuffer:1024*1024});
    // Secrets stay with the owning Agent. No fallback to unredacted logs when it is offline.
    const cleaned=await call(agent,'/admin/redact','POST',JSON.stringify({text:stdout}),{'Content-Type':'application/json'});if(cleaned.status!==200)fail('redaction_unavailable',503);
    return reply(res,200,{text:redact(cleaned.data.text),redacted:true});
   }
   if(req.method==='POST'&&m[2]==='/restart'){
    if(!canRestart)fail('restart_not_authorized',403);
    const args=jsonBody(await readBody(req,4096));if(args.confirm!==true)fail('confirmation_required',409);
    if(Object.keys(args).some(k=>k!=='confirm'))fail('unknown_field');
    const requestId=req.headers['x-request-id'];if(!REQUEST_ID.test(requestId||''))fail('invalid_request_id');
    audit.append({actor:'owner',agentId:agent.id,action:'restart',requestId,phase:'accepted'});
    const row=restarts.submit({requestId,action:'restart',args:{agentId:agent.id},agentId:agent.id,execute:async()=>{
     if(!demo)await execCommand('/usr/bin/sudo',['-n','/usr/bin/systemctl','restart',agent.unit],{timeout:30000,maxBuffer:8192});
     audit.append({actor:'owner',agentId:agent.id,action:'restart',requestId,phase:'completed'});return {text:'重启指令已执行，正在等待状态恢复'};
    }});return reply(res,202,{jobId:row.id,state:row.state});
   }
   const allowed=/^\/admin\/(status|automations|runs|actions|config|resources|actions\/[a-z][a-z0-9-]*|jobs\/[\w-]+(?:\/result)?)$/;
   if(!allowed.test(m[2]))fail('not_found',404);
   if(!['GET','POST','PUT'].includes(req.method))fail('method_not_allowed',405);
   const write=req.method!=='GET',requestId=req.headers['x-request-id'];
   if(write&&!REQUEST_ID.test(requestId||''))fail('invalid_request_id');
   const body=write?await readBody(req):undefined;
   if(write)audit.append({actor:'owner',agentId:agent.id,action:m[2],requestId,phase:'forwarded'});
   const r=await call(agent,m[2]+u.search,req.method,body,{'Content-Type':req.headers['content-type']||'application/json',...(requestId?{'X-Request-ID':requestId}:{})});
   if(write)audit.append({actor:'owner',agentId:agent.id,action:m[2],requestId,phase:r.status<300?'accepted':'rejected',status:r.status,jobId:r.data.jobId});
   reply(res,r.status,r.data);
  }catch(e){if(!res.headersSent)reply(res,e.status||503,{error:e.status?e.code:'service_unavailable'});else res.end();}
 });
 server.on('close',()=>restarts.close());
 server.requestTimeout=30000;server.headersTimeout=10000;
 return {server,listen:()=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',()=>resolve(server.address()));}),audit};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const config=load(process.env.CONSOLE_CONFIG||'/etc/agent-console/registry.json',null);if(!config)throw Error('Missing registry');
 const gateway=createGateway({...config,token:process.env.GATEWAY_TOKEN,agents:config.agents.map(a=>({...a,token:process.env[a.tokenEnv]})),directory:process.env.STATE_DIRECTORY||'/var/lib/agent-console',canRestart:process.env.ALLOW_AGENT_RESTART==='true'});
 await gateway.listen();console.log('agent_console_gateway_ready');
}
