import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
const ids='(?:consumer|project|contract|meeting)';
export function routeFor(raw){
 if(typeof raw!=='string'||!raw.startsWith('/api/console/')||raw.includes('%')||raw.includes('\\'))return null;
 const u=new URL(raw,'http://localhost'); const p=u.pathname.slice('/api/console'.length);
 if(['/overview','/runs','/web-projects'].includes(p)&&!u.search)return p;
 if(new RegExp(`^/agents/${ids}/admin/runs$`).test(p)&&!u.search)return p;
 if(new RegExp(`^/agents/${ids}/logs$`).test(p)&&/^\?level=(all|warn|error)$/.test(u.search))return p+u.search;
 return null;
}
export function createReadonly({snapshot='/var/lib/agent-console-public/snapshot.json',authURL='http://127.0.0.1:3218/api/status',fetcher=fetch,read=()=>readFile(snapshot,'utf8'),now=Date.now}={}){
 let active=0;
 return http.createServer(async(req,res)=>{
  const reply=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store','Vary':'Cookie','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));};
  if(req.method!=='GET')return reply(405,{error:'read_only'});
  const route=routeFor(req.url);if(!route)return reply(404,{error:'not_found'});
  if(req.headers.origin&&req.headers.origin!=='https://monitor.linlee.com.cn')return reply(403,{error:'origin_forbidden'});
  const cookies=req.headers.cookie??'';
  const session=cookies.split(';').map(v=>v.trim()).filter(v=>v.startsWith('agent_monitor_session='));
  if(session.length!==1||!/^agent_monitor_session=[A-Za-z0-9_-]{43}$/.test(session[0]))return reply(401,{error:'login_required'});
  if(active>=8)return reply(429,{error:'busy'});
  active++;
  try{
   const auth=await fetcher(authURL,{headers:{Cookie:session[0]},redirect:'error',signal:AbortSignal.timeout(4000)});
   await auth.body?.cancel();
   if(auth.status===401)return reply(401,{error:'login_required'});
   if(auth.status!==200)return reply(503,{error:'authentication_unavailable'});
   const raw=await read();if(Buffer.byteLength(raw)>4*1024*1024)throw Error('snapshot_too_large');
   const data=JSON.parse(raw);const item=data.routes?.[route];
   const age=now()-Date.parse(item?.at??'');
   if(data.version!==1||!item?.data||!Number.isFinite(age)||age< -30000||age>90000)return reply(503,{error:'snapshot_stale_or_unavailable'});
   reply(200,item.data);
  }catch{reply(503,{error:'read_service_unavailable'});}finally{active--;}
 });
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const server=createReadonly();server.requestTimeout=10000;server.headersTimeout=5000;server.maxHeadersCount=30;
 server.listen(3219,'127.0.0.1');
}
