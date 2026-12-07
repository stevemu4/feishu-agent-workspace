// Run on an independent always-on host behind an HTTPS reverse proxy.
// No local-Mac watchdog can alert after that same Mac loses power/network.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {timingSafeEqual} from 'node:crypto';
import {fileURLToPath} from 'node:url';
export function startMonitor({token,webhook,file='monitor-state.json',grace=300000,port=8787,host='127.0.0.1',now=Date.now,fetchImpl=fetch}={}) {
if(token.length<24||!/^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[^/?#]+$/.test(webhook))throw new Error('Configure HEARTBEAT_TOKEN (24+ characters) and a Feishu ALERT_WEBHOOK.');
if(!Number.isFinite(grace)||grace<1000)throw new Error('Invalid heartbeat grace');
let state={startedAt:now(),lastSeen:null,alerted:false};try{state=JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
function save(){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file+'.tmp',JSON.stringify(state),{mode:0o600});fs.renameSync(file+'.tmp',file);}
const server=http.createServer(async(req,res)=>{
  if(req.method!=='POST'||req.url!=='/heartbeat'){res.writeHead(404).end();return;}
  const supplied=Buffer.from(req.headers.authorization||''),expected=Buffer.from('Bearer '+token);
  if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected)){res.writeHead(401).end();return;}
  let content='',bytes=0;try{for await(const part of req){bytes+=part.length;if(bytes>1024){res.writeHead(413).end();return;}content+=part;}const data=JSON.parse(content);if(data.status!=='ok')throw new Error();}catch{res.writeHead(400).end();return;}
  state.lastSeen=now();save();res.writeHead(204).end();
});
async function notice(text){const response=await fetchImpl(webhook,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({msg_type:'text',content:{text}}),signal:AbortSignal.timeout(10000)});const data=await response.json();if(!response.ok||data.code!==0)throw new Error('alert rejected');}
let checking=false;
async function check(){if(checking)return;checking=true;try{
 const stale=now()-(state.lastSeen||state.startedAt)>grace;
 if(stale&&!state.alerted){await notice('消费资讯助手离线或健康检查异常：超过'+Math.round(grace/60000)+'分钟未收到有效心跳，请检查Mac电源、休眠、网络及Agent。');state.alerted=true;save();}
 if(!stale&&state.alerted){await notice('消费资讯助手恢复有效心跳。');state.alerted=false;save();}
}catch{console.error('monitor_alert_failed');}finally{checking=false;}}
server.requestTimeout=15000;server.headersTimeout=10000;
server.listen(port,host);const timer=setInterval(check,60000);
return {server,check,close:()=>{clearInterval(timer);return new Promise(resolve=>server.close(resolve));}};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))startMonitor({token:process.env.HEARTBEAT_TOKEN||'',webhook:process.env.ALERT_WEBHOOK||'',file:process.env.MONITOR_STATE_FILE||'monitor-state.json',grace:Number(process.env.HEARTBEAT_GRACE_MS||300000),port:Number(process.env.PORT||8787),host:process.env.HOST||'127.0.0.1'});
