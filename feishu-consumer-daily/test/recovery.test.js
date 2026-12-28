import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JobLedger, jobId, processJob, dueReports, dailyDeliveryDeadline, expireDailyJobs } from '../src/job-ledger.js';
import { SearchClient, withTaskBudget, taskSignal } from '../src/runtime-control.js';
import { AsyncLimiter } from '../src/safety.js';
import { setTimeout as sleep } from 'node:timers/promises';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let now = Date.parse('2026-09-06T10:00:00+08:00');
  const ledger = new JobLedger(path.join(dir, 'jobs.json'), { now: () => now });
  const id = jobId('daily', '2026-09-05', 'chat_id', 'test-target');
  ledger.ensure(id, { kind: 'daily', date: '2026-09-05', expiresAt: now + 86400000 });
  return { ledger, id, advance: ms => now += ms, dir };
}
test('recovers generation after outage and persists success across restart', async t => {
  const { ledger, id, advance } = fixture(t);
  let calls = 0, sends = 0;
  const handlers = { generate: async () => { if (++calls === 1) throw new Error('offline'); return 'report'; }, send: async () => { sends++; return 'message'; } };
  assert.equal(await processJob(ledger, id, handlers), 'retry_pending');
  assert.equal(await processJob(ledger, id, handlers), 'waiting');
  advance(300000);
  assert.equal(await processJob(ledger, id, handlers), 'sent');
  assert.equal(await processJob(new JobLedger(ledger.file), id, handlers), 'already_sent');
  assert.equal(calls, 2); assert.equal(sends, 1);
});
test('uncertain delivery reuses the frozen report and UUID without regenerating', async t => {
  const { ledger, id, advance } = fixture(t);
  let generated = 0, sent = 0; const uuids = [];
  const handlers = { generate: async () => { generated++; return 'same body'; }, send: async (body, uuid) => { assert.equal(body, 'same body'); uuids.push(uuid); if (++sent === 1) throw new Error('lost ack'); return 'message'; } };
  assert.equal(await processJob(ledger, id, handlers), 'delivery_uncertain');
  advance(300000);
  assert.equal(await processJob(ledger, id, handlers), 'sent');
  assert.equal(generated, 1); assert.equal(uuids[0], uuids[1]);
});
test('crash after sending cannot cause blind duplicate after the UUID window', async t => {
  const { ledger, id, advance } = fixture(t);
  ledger.update(id, { status: 'sending', report: 'draft', sendingAt: ledger.now(), uuid: 'stable' });
  advance(51 * 60000);
  let sends = 0;
  assert.equal(await processJob(ledger, id, { generate: async () => 'wrong', send: async () => { sends++; return 'bad'; } }), 'needs_review');
  assert.equal(sends, 0);
});
test('corrupt delivery ledger fails closed and two workers cannot send one job', async t => {
  const { ledger, id } = fixture(t);
  const unlock = ledger.lock(id);
  assert.equal(await processJob(ledger, id, {}), 'busy'); unlock();
  fs.writeFileSync(ledger.file, '{broken');
  assert.throws(() => ledger.load());
});
test('daily delivery is limited to yesterday within the Beijing morning window', () => {
  assert.deepEqual(dueReports(Date.parse('2026-09-06T09:59:00+08:00'), 10, 0, 'daily'), []);
  assert.deepEqual(dueReports(Date.parse('2026-09-06T10:00:00+08:00'), 10, 0, 'daily'), ['2026-09-05']);
  assert.deepEqual(dueReports(Date.parse('2026-09-06T11:59:59+08:00'), 10, 0, 'daily'), ['2026-09-05']);
  for (const time of ['12:00:00', '21:43:00', '23:59:59']) {
    assert.deepEqual(dueReports(Date.parse(`2026-09-06T${time}+08:00`), 10, 0, 'daily'), []);
  }
  assert.deepEqual(dueReports(Date.parse('2026-09-07T10:00:00+08:00'), 10, 0, 'daily'), ['2026-09-06']);
  assert.deepEqual(dueReports(Date.parse('2026-09-06T09:59:00+08:00'), 10, 0, 'self-media'), []);
  assert.deepEqual(dueReports(Date.parse('2026-09-06T21:43:00+08:00'), 10, 0, 'self-media'), ['2026-09-06']);
});
test('report finishing after noon is saved but never sent', async t => {
  const { ledger, id, advance } = fixture(t);
  advance(119 * 60000);
  let sends = 0;
  const result = await processJob(ledger, id, {
    generate: async () => { advance(60000); return 'late report'; },
    send: async () => { sends++; return 'message'; },
  });
  assert.equal(result, 'expired');
  assert.equal(ledger.get(id).report, 'late report');
  assert.equal(sends, 0);
});
test('a failure crossing noon does not send a late delay notification', async t => {
  const { ledger, id, advance } = fixture(t);
  let notices = 0;
  const result = await processJob(ledger, id, {
    generate: async () => { advance(2 * 3600000); throw new Error('timeout'); },
    send: async () => assert.fail('late send'),
    onFailure: async () => { notices++; },
  });
  assert.equal(result, 'expired');
  assert.equal(notices, 0);
});
test('old retry ledgers expire on restart without touching delivered jobs', async t => {
  const { ledger, id, advance } = fixture(t);
  const sentId = jobId('daily', '2026-09-04', 'chat_id', 'test-target');
  ledger.ensure(sentId, { kind: 'daily', date: '2026-09-04' });
  ledger.update(sentId, { status: 'sent', messageId: 'original', deliveredAt: ledger.now() });
  const sent = ledger.get(sentId);
  ledger.update(id, { status: 'retry_pending', report: 'cached draft' });
  advance(12 * 3600000);
  const reopened = new JobLedger(ledger.file, { now: ledger.now });
  assert.equal(expireDailyJobs(reopened), 1);
  assert.equal(reopened.get(id).status, 'expired');
  assert.equal(reopened.get(id).expiresAt, dailyDeliveryDeadline('2026-09-05'));
  assert.deepEqual(reopened.get(sentId), sent);
  assert.equal(await processJob(reopened, id, {
    generate: async () => assert.fail('stale generation'),
    send: async () => assert.fail('stale delivery'),
  }), 'expired');
  assert.equal(expireDailyJobs(reopened), 0);
});
test('direct processing of an old cached report also enforces the new cutoff', async t => {
  const { ledger, id, advance } = fixture(t);
  ledger.update(id, { report: 'old draft', status: 'ready' });
  advance(12 * 3600000);
  assert.equal(await processJob(ledger, id, {
    generate: async () => assert.fail('regeneration'),
    send: async () => assert.fail('evening delivery'),
  }), 'expired');
});
test('imports historical delivery with its report date, not a fabricated current delivery time', t => {
  const { ledger } = fixture(t);
  const id = jobId('daily', '2026-08-30', 'chat_id', 'test-target');
  ledger.seedSent(id);
  assert.equal(ledger.get(id).date, '2026-08-30');
  assert.equal(ledger.get(id).status, 'sent');
  assert.equal(ledger.get(id).deliveredAt, undefined);
});
test('authentication failure opens the circuit; recovery probe works after cooldown', async () => {
  let calls = 0, now = 0;
  const client = new SearchClient({ now: () => now, fetchImpl: async () => { calls++; return calls === 1 ? { ok: false, status: 401 } : { ok: true, json: async () => ({ results: [{ title: 'ok' }] }) }; } });
  await assert.rejects(client.search({}), error => error.status === 401);
  await assert.rejects(client.search({}), /冷却/);
  assert.equal(calls, 1); now += 6 * 3600000 + 1;
  assert.equal((await client.search({})).length, 1);
});
test('rate limiting honors Retry-After without burning local retries', async () => {
  let calls = 0;
  const client = new SearchClient({ fetchImpl: async () => { calls++; return { ok: false, status: 429, headers: new Headers({ 'Retry-After': '300' }) }; } });
  await assert.rejects(client.search({}), error => error.retryAfterMs === 300000);
  assert.equal(calls, 1);
});
test('task deadline cancels work and queued cancellation does not starve the next task', async () => {
  await assert.rejects(withTaskBudget({ test: true }, 10, () => sleep(100, null, { signal: taskSignal() })), /abort/i);
  const limiter = new AsyncLimiter(1); let release;
  const active = limiter.run(() => new Promise(resolve => { release = resolve; }));
  const abort = new AbortController();
  const queued = limiter.run(() => assert.fail('cancelled task ran'), { signal: abort.signal });
  abort.abort(); await assert.rejects(queued); release(); await active;
  assert.equal(await limiter.run(async () => 42), 42);
});

test('manual run after noon shares scheduled issue lock and never duplicates sent issue', async t=>{
 const {ledger,id,advance}=fixture(t);advance(4*3600000);let sends=0,release;
 const waiting=new Promise(r=>release=r),handlers={manual:true,requestId:'console-request-0001',generate:async()=>{await waiting;return 'report';},send:async()=>{sends++;return 'receipt';}};
 const first=processJob(ledger,id,handlers);await new Promise(r=>setImmediate(r));assert.equal(await processJob(ledger,id,handlers),'busy');release();assert.equal(await first,'sent');
 assert.equal(await processJob(ledger,id,{...handlers,manual:false}),'already_sent');assert.equal(sends,1);
});
test('manual override cannot revive a delivery requiring verification',async t=>{
 const {ledger,id}=fixture(t);ledger.update(id,{status:'needs_review',sendingAt:ledger.now(),report:'frozen'});let sends=0;
 assert.equal(await processJob(ledger,id,{manual:true,requestId:'console-request-0002',generate:async()=>'',send:async()=>{sends++;return 'bad';}}),'needs_review');assert.equal(sends,0);
});

import { reconcileDailyJob } from '../src/job-ledger.js';
import { markHealth, healthSnapshot } from '../src/health.js';

test('11:58 missing receipt survives noon and restart, closes only on confirmed review', async t=>{
  const {ledger,id,advance}=fixture(t);
  advance(118*60000);
  let sends=0;
  const handlers={generate:async()=>'frozen',send:async()=>{sends++;throw Error('timeout')}};
  assert.equal(await processJob(ledger,id,handlers),'delivery_uncertain');
  assert.equal(healthSnapshot({jobs:[ledger.get(id)]}).jobsNeedingAttention,1);
  advance(3*60000);
  const reopened=new JobLedger(ledger.file,{now:ledger.now});
  assert.equal(expireDailyJobs(reopened),1);
  assert.equal(expireDailyJobs(reopened),0);
  assert.equal(reopened.get(id).status,'needs_review');
  assert.equal(reopened.get(id).autoRetryStoppedAt,ledger.now());
  assert.equal(await processJob(reopened,id,handlers),'needs_review');
  assert.equal(await processJob(reopened,id,{...handlers,manual:true}),'needs_review');
  markHealth('scheduler');markHealth('ws');
  const health=()=>healthSnapshot({jobs:[reopened.get(id)]});
  assert.equal(health().ok,false);
  const review=args=>reconcileDailyJob(reopened,id,{outcome:'received',requestId:'review-1',...args});
  assert.throws(()=>review({}),/消息编号/);
  assert.equal(health().jobsNeedingAttention,1);
  review({messageId:'om_example'});
  assert.equal(reopened.get(id).messageId,'om_example');
  assert.equal(reopened.get(id).deliveredAt,undefined);
  assert.equal(reopened.get(id).review.checkedAt,ledger.now());
  assert.equal(health().ok,true);
  assert.equal(await processJob(reopened,id,handlers),'already_sent');
  assert.equal(sends,1);
});

test('legacy expired jobs with send evidence are never purged or automatically retried after review',async t=>{
  const {ledger,id,advance}=fixture(t);
  ledger.update(id,{status:'expired',sendingAt:ledger.now(),report:'draft'});
  advance(91*86400000);
  ledger.update('unrelated',{status:'sent'});
  assert.equal(healthSnapshot({jobs:[ledger.get(id)]}).jobsNeedingAttention,1);
  assert.equal(expireDailyJobs(ledger),1);
  reconcileDailyJob(ledger,id,{outcome:'not_received',requestId:'review-2'});
  assert.equal(healthSnapshot({jobs:[ledger.get(id)]}).jobsNeedingAttention,0);
  assert.equal(await processJob(ledger,id,{}),'not_received');
});

test('send itself crossing noon distinguishes an unknown outcome from definite rejection',async t=>{
  for (const definiteFailure of [false,true]) {
    const {ledger,id,advance}=fixture(t);
    advance(119*60000);
    const status=await processJob(ledger,id,{generate:async()=>'report',send:async()=>{
      advance(60001);
      throw Object.assign(Error('failed'),{definiteFailure});
    },onFailure:async()=>assert.fail('never send a late delay notice')});
    assert.equal(status,definiteFailure?'expired':'needs_review');
    assert.equal(healthSnapshot({jobs:[ledger.get(id)]}).jobsNeedingAttention,1);
  }
});

test('definite permission rejection can recover before noon without regenerating',async t=>{
  const {ledger,id,advance}=fixture(t);
  let attempts=0,generated=0;
  const handlers={generate:async()=>{generated++;return 'draft'},send:async()=>{
    if(!attempts++) throw Object.assign(Error('no access'),{status:403,definiteFailure:true});
    return 'ok';
  }};
  await processJob(ledger,id,handlers);
  assert.equal(ledger.get(id).deliveryBlocked,true);
  advance(5*60000);
  assert.equal(await processJob(ledger,id,handlers),'sent');
  assert.equal(generated,1);
  assert.equal(ledger.get(id).deliveryBlocked,false);
});
test('a late rejection stays visible after expiry and cannot be auto-sent',async t=>{
  const {ledger,id,advance}=fixture(t);advance(119*60000);
  await processJob(ledger,id,{generate:async()=>'draft',send:async()=>{throw Object.assign(Error(),{status:403,definiteFailure:true})}});
  advance(60000);expireDailyJobs(ledger);
  assert.equal(ledger.get(id).missed,true);
  assert.equal(await processJob(ledger,id,{}),'expired');
});

test('saved tag-only daily cannot reach Feishu on retry or be marked as an uncertain delivery',async t=>{
  const {ledger,id}=fixture(t);
  const report='消费日报｜2026-09-05\n🥤 茶饮行业上新动态\n①【1点点】新品上新：#1点点# #一点点# #大橘大绿# #1点点新品#。｜[来源](https://example.com/news/1)';
  ledger.update(id,{report,status:'retry_pending'});
  let sends=0;
  await processJob(ledger,id,{send:async()=>{sends++;return 'wrong';}});
  assert.equal(sends,0);
  assert.ok(!ledger.get(id).sendingAt);
  assert.equal(ledger.get(id).report,report);
  assert.equal(ledger.get(id).error.stage,'quality');
});
