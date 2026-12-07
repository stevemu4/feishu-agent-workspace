import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {startMonitor} from '../scripts/external-monitor.mjs';
import {markHealth,healthSnapshot} from '../src/health.js';
test('local health detects stale scheduler and delivery tasks needing review',()=>{
 const now=Date.now();markHealth('ws',now);markHealth('scheduler',now);assert.equal(healthSnapshot({now}).ok,true);
 markHealth('wsDisconnected');assert.equal(healthSnapshot({now}).ok,false);markHealth('ws',now);
 assert.equal(healthSnapshot({now:now+180001}).ok,false);
 assert.equal(healthSnapshot({now,jobs:[{status:'needs_review'}]}).ok,false);
 assert.equal(healthSnapshot({now,jobs:[{status:'expired',attempts:10}]}).ok,true);
});
test('external monitor authenticates heartbeats, alerts once when stale, then sends one recovery',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v20-monitor-'));let now=1000;const sent=[];const token='test-heartbeat-token-1234567890';
 const monitor=startMonitor({token,webhook:'https://open.feishu.cn/open-apis/bot/v2/hook/test',file:path.join(dir,'state.json'),grace:1000,port:0,now:()=>now,fetchImpl:async(url,options)=>{sent.push(JSON.parse(options.body));return {ok:true,json:async()=>({code:0})};}});
 try{
 await once(monitor.server,'listening');const url='http://127.0.0.1:'+monitor.server.address().port+'/heartbeat';
 assert.equal((await fetch(url,{method:'POST',body:'{}'})).status,401);
 now=2500;await monitor.check();await monitor.check();assert.equal(sent.length,1);assert.match(sent[0].content.text,/离线/);
 assert.equal((await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+token},body:JSON.stringify({status:'ok'})})).status,204);
 await monitor.check();await monitor.check();assert.equal(sent.length,2);assert.match(sent[1].content.text,/恢复/);
 assert.doesNotMatch(fs.readFileSync(path.join(dir,'state.json'),'utf8'),/test-heartbeat-token/);
 }finally{await monitor.close();fs.rmSync(dir,{recursive:true,force:true});}
});
