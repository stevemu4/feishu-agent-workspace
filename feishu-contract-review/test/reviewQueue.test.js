import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReviewQueue } from '../src/util/reviewQueue.js';
const event = id => ({ message: { message_id: id, chat_id: 'fake-group' } });
const idle = async q => { for (let i=0;i<100 && q.active.size;i++) await new Promise(r=>setTimeout(r,1)); assert.equal(q.active.size,0); };
function fixture(t) { const dir=fs.mkdtempSync(path.join(os.tmpdir(),'review-queue-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir; }
test('admission is durable before handler runs; duplicate and capacity are enforced', async t=>{
 const directory=fixture(t);let calls=0,release;const gate=new Promise(r=>{release=r;});
 const q=new ReviewQueue({directory,maxPending:1,handler:async()=>{calls++;await gate;}});
 assert(q.enqueue(event('m1')));assert.equal(calls,0);assert.equal(fs.readdirSync(directory).filter(n=>n.endsWith('.json')).length,1);
 assert.equal(q.enqueue(event('m1')),false);assert.throws(()=>q.enqueue(event('m2')),/队列/);
 release();await idle(q);assert.equal(calls,1);
 const restored=new ReviewQueue({directory,handler:async()=>{throw new Error('duplicate');}});
 assert.equal(restored.enqueue(event('m1')),false);
});
test('disk rejection does not acknowledge or retain a ghost job', t=>{
 const directory=fixture(t);const q=new ReviewQueue({directory,handler:async()=>{}});
 q.persist=()=>{throw new Error('disk unavailable');};assert.throws(()=>q.enqueue(event('m1')),/disk/);assert.equal(q.jobs.size,0);
});
test('restart resumes accepted work using persisted inference and the original send payload', async t=>{
 const directory=fixture(t);let now=1000;
 const q=new ReviewQueue({directory,now:()=>now,handler:async()=>{},concurrency:0});q.enqueue(event('m1'));
 const job=q.jobs.get('m1');job.status='running';q.persist(job);
 await q.context(job).step('summary',async()=> 'frozen summary');
 // Model a crash after durable send intent, before any response is observed.
 job.steps.card={startedAt:now,payload:{content:'original',uuid:'same-id'}};q.persist(job);
 now+=600000;let sent,modelCalls=0;
 const resumed=new ReviewQueue({directory,now:()=>now,handler:async(_e,ctx)=>{
  assert.equal(await ctx.step('summary',async()=>{modelCalls++;return 'changed';}),'frozen summary');
  await ctx.send('card',{content:'different'},async payload=>{sent=payload;return 'message-id';});
 }});resumed.kick();await idle(resumed);assert.equal(modelCalls,0);assert.equal(sent.content,'original');assert.equal(resumed.jobs.get('m1').status,'done');
});
test('uncertain send beyond safe window and uncertain record writes stop for review',async t=>{
 for(const kind of ['send','record']){
  const directory=path.join(fixture(t),kind);let sends=0;
  const q=new ReviewQueue({directory,concurrency:0,handler:async()=>{}});q.enqueue(event('m1'));
  const j=q.jobs.get('m1');j.status='running';j.steps[kind]={startedAt:1,payload:{}};q.persist(j);
  const resumed=new ReviewQueue({directory,now:()=>3600000,handler:async(_e,ctx)=>kind==='send'?ctx.send(kind,{},async()=>{sends++;}):ctx.once(kind,async()=>{sends++;})});
  resumed.kick();await idle(resumed);assert.equal(sends,0);assert.equal(resumed.jobs.get('m1').status,'needs_review');
 }
});
test('corrupted storage fails closed',t=>{
 const directory=fixture(t);fs.writeFileSync(path.join(directory,'broken.json'),'{');assert.throws(()=>new ReviewQueue({directory,handler:async()=>{}}));
});
test('uncertain non-idempotent record error stays reviewable instead of losing its intent',async t=>{
 const directory=fixture(t);
 const q=new ReviewQueue({directory,handler:async(_e,ctx)=>{await ctx.once('record',async()=>{throw new Error('timeout after remote write');});}});
 q.enqueue(event('m1'));await idle(q);
 assert.equal(q.jobs.get('m1').status,'needs_review');assert(q.jobs.get('m1').steps.record);
});
