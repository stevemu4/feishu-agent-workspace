import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {UsageMeter,createMeteredFetch,runtimeSnapshot,startRuntimeMonitor} from '../src/monitor/telemetry.mjs';
const temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'agent-meter-test-'));
test('meter saves only allowlisted usage, preserves original response and counts each retry',async t=>{
 t.mock.method(Date, 'now', () => Date.parse('2026-10-20T12:00:00Z'));
 const dir=temp();try{
  const meter=new UsageMeter(dir),call=createMeteredFetch(meter);
  const options={body:JSON.stringify({model:'deepseek-flash',messages:[{content:'PRIVATE PROMPT'}]}),headers:{Authorization:'SECRET'}};
  const response=await call('https://api.deepseek.com/chat/completions',options,async()=>new globalThis.Response(JSON.stringify({choices:[{message:{content:'PRIVATE RESPONSE'}}],usage:{prompt_tokens:100,completion_tokens:20,prompt_cache_hit_tokens:25,secret:'SECRET'}})));
  assert.equal((await response.json()).choices[0].message.content,'PRIVATE RESPONSE');
  await call('https://api.deepseek.com/chat/completions',options,async()=>new globalThis.Response('failure',{status:429}));
  await assert.rejects(call('https://api.deepseek.com/chat/completions',options,async()=>{throw new Error('network');}));
  const s=meter.summary();assert.equal(s.calls,3);assert.equal(s.unpriced,2);assert.equal(s.inputTokens,100);assert.equal(s.failures,2);assert.ok(s.upperCny>0);
  assert.doesNotMatch(fs.readFileSync(path.join(dir,fs.readdirSync(dir)[0]),'utf8'),/PRIVATE|SECRET|Authorization|messages/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('missing usage and non-DeepSeek model requests remain unpriced; write failure cannot fail business call',async()=>{
 const dir=temp();try{
 const meter=new UsageMeter(dir),call=createMeteredFetch(meter);
 await call('https://api.deepseek.com/chat/completions',{body:'{"model":"deepseek-flash"}'},async()=>new globalThis.Response('{}'));
 await call('https://other.example/chat/completions',{body:'{"model":"deepseek-flash"}'},async()=>new globalThis.Response('{"usage":{"prompt_tokens":5,"completion_tokens":2}}'));
 assert.equal(meter.summary().unpriced,2);
 const broken=createMeteredFetch({record(){throw new Error('disk full');}});
 assert.equal((await broken('https://api.deepseek.com/chat/completions',{},async()=>new globalThis.Response('{}'))).status,200);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('runtime samples current SDK state, persists meter start across restarts and excludes business payloads',()=>{
 const dir=temp();try{
 const meter=new UsageMeter(path.join(dir,'usage'));let state='connected';const ws={getConnectionStatus:()=>({state})};
 const first=startRuntimeMonitor(ws,{meter,directory:dir});globalThis.clearInterval(first);
 const a=JSON.parse(fs.readFileSync(path.join(dir,'monitor-runtime.json')));assert.equal(a.connection,'connected');assert.equal(a.usage.calls,0);assert.equal(a.pid,process.pid);
 state='reconnecting';assert.equal(runtimeSnapshot(ws,meter,a.meteredSince).connection,'disconnected');
 const second=startRuntimeMonitor(ws,{meter,directory:dir});globalThis.clearInterval(second);
 const b=JSON.parse(fs.readFileSync(path.join(dir,'monitor-runtime.json')));assert.equal(b.meteredSince,a.meteredSince);assert.equal(b.connection,'disconnected');
 assert.equal(fs.statSync(path.join(dir,'monitor-runtime.json')).mode&0o777,0o600);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
