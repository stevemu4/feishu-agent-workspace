import { needsVerification } from './job-ledger.js';
import http from 'node:http';
import { beijingDay, usageMeter } from './usage.js';
import { taskFetch, logEvent } from './runtime-control.js';
let daily = {valid:true, time:'', issue:''};
export function setDailySchedule(schedule) { daily = schedule; }
const state={startedAt:Date.now(),wsReadyAt:null,wsConnected:false,schedulerAt:null,lastHeartbeatAt:null,heartbeatError:false};
export function markHealth(kind,now=Date.now()) {if(kind==='ws'){state.wsReadyAt=now;state.wsConnected=true;}if(kind==='wsDisconnected')state.wsConnected=false;if(kind==='scheduler')state.schedulerAt=now;}
export function healthSnapshot({now=Date.now(),jobs=[]}={}) {
  const failed=jobs.filter(j=>j.missed||j.deliveryBlocked||needsVerification(j)||(!['sent','expired','not_received'].includes(j.status)&&j.attempts>=3));
  const ok=daily.valid && state.wsConnected && !!state.wsReadyAt && !!state.schedulerAt && now-state.schedulerAt<180000 && !failed.length;
  return {ok,dailyTime:daily.time,dailyScheduleIssue:daily.issue,startedAt:state.startedAt,uptimeSeconds:Math.floor((now-state.startedAt)/1000),schedulerAt:state.schedulerAt,wsReadyAt:state.wsReadyAt,wsConnected:state.wsConnected,connectionNote:'长连接状态由SDK事件及每15秒连接检查确认；持续断线3分钟自动重启恢复',jobsNeedingAttention:failed.length,lastHeartbeatAt:state.lastHeartbeatAt,heartbeatError:state.heartbeatError,externalMonitoringConfigured:!!process.env.HEALTH_HEARTBEAT_URL};
}
export function startHealthServer({port=Number(process.env.HEALTH_PORT||8766),getJobs=()=>[]}={}) {
  if(port===0)return null;
  const server=http.createServer((req,res)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
    if(!['127.0.0.1:'+port,'localhost:'+port].includes(req.headers.host)){res.writeHead(403).end();return;}
    if(req.method!=='GET'){res.writeHead(405).end();return;}
    if(req.url==='/healthz'){let health;try{health=healthSnapshot({jobs:getJobs()});}catch{health={ok:false,error:'任务账本无法读取，请检查本地文件'};}res.writeHead(health.ok?200:503,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(health));return;}
    if(req.url==='/usage'){try{res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(usageMeter.summary(beijingDay().slice(0,7)+'-01')));}catch{res.end(JSON.stringify({error:'用量文件无法读取'}));}return;}
    if(req.url!=='/'){res.writeHead(404).end();return;}
    res.setHeader('Content-Security-Policy',"default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'");
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(`<!doctype html><meta charset="utf-8"><title>消费资讯助手 · 运行与用量</title><style>body{font:16px system-ui;max-width:880px;margin:48px auto;padding:24px;background:#f5f4ef;color:#192c28}h1{font-size:28px}section{background:white;border-radius:16px;padding:24px;margin:20px 0}pre{white-space:pre-wrap;line-height:1.6}small{color:#52635f}</style><h1>消费资讯助手 · 运行与用量</h1><small>仅本机访问 · 每30秒更新 · 只记录本 Agent，不是共享 Key 的官方账单</small><section><h2>运行状态</h2><pre id="health">读取中…</pre></section><section><h2>本月调用</h2><pre id="usage">读取中…</pre></section><script>async function update(){try{const h=await(await fetch('/healthz')).json(),u=await(await fetch('/usage')).json();document.getElementById('health').textContent=(h.ok?'运行正常':'需要检查')+'\\n运行时长：'+h.uptimeSeconds+' 秒\\n最近调度：'+(h.schedulerAt?new Date(h.schedulerAt).toLocaleString():'尚未确认')+'\\n待关注任务：'+h.jobsNeedingAttention+'\\n独立心跳接入：'+(h.externalMonitoringConfigured?'已配置，需核验外部监控':'未配置')+'\\n'+h.connectionNote;document.getElementById('usage').textContent='调用 '+u.calls+' 次；成功 '+u.successes+'，失败/不确定 '+u.failures+'\\n输入 '+u.inputTokens+' tokens；输出 '+u.outputTokens+' tokens\\n已估价部分 ¥'+u.lowerCny.toFixed(4)+'–¥'+u.upperCny.toFixed(4)+'；未估价 '+u.unpriced+' 次\\n价格快照 '+u.pricingSnapshot+'，含峰谷价格区间\\n'+u.scope;}catch{document.getElementById('health').textContent='无法连接本机 Agent';}}update();setInterval(update,30000);</script>`);
  });
  server.on('error',error=>logEvent('health_server_failed',{code:error.code}));
  server.listen(port,'127.0.0.1',()=>logEvent('health_server_ready',{port}));return server;
}
export function startExternalHeartbeat({getJobs=()=>[]}={}) {
  const endpoint=process.env.HEALTH_HEARTBEAT_URL,token=process.env.HEALTH_HEARTBEAT_TOKEN;
  if(!endpoint)return null;
  const url=new URL(endpoint);
  if(url.protocol!=='https:'||url.username||url.password||!token||token.length<24)throw new Error('外部心跳需要HTTPS地址及至少24字符的独立Token');
  let sending=false;
  const tick=async()=>{
    if(sending)return;sending=true;
    try {
      const health=healthSnapshot({jobs:getJobs()});if(!health.ok)return;
      const response=await taskFetch(endpoint,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({status:'ok',at:Date.now()}),signal:AbortSignal.timeout(10000),redirect:'error'});
      if(!response.ok)throw new Error('heartbeat rejected');state.lastHeartbeatAt=Date.now();state.heartbeatError=false;
    }catch{state.heartbeatError=true;logEvent('external_heartbeat_failed');}finally{sending=false;}
  };
  tick();return setInterval(tick,60000);
}
