import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UsageMeter, createMeteredFetch, startRuntimeMonitor } from '../src/monitor/telemetry.mjs';

test('meeting usage records counts without meeting text or credentials; failed calls remain unpriced', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-10-20T12:00:00Z'));
  const dir = mkdtempSync(join(tmpdir(), 'meeting-meter-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const meter = new UsageMeter(join(dir, 'api-usage'));
  const tracked = createMeteredFetch(meter);
  const fake = async () => new Response(JSON.stringify({ usage: { prompt_tokens: 100, completion_tokens: 20 }, choices: [{ message: { content: 'private meeting' } }] }));
  const result = await tracked('https://api.deepseek.com/chat/completions', { body: JSON.stringify({ model: 'deepseek-flash', messages: ['private meeting'] }), headers: { Authorization: 'Bearer private-key' } }, fake);
  assert.equal((await result.json()).choices[0].message.content, 'private meeting');
  await assert.rejects(tracked('https://api.deepseek.com/chat/completions', { body: JSON.stringify({ model: 'deepseek-flash' }) }, async () => { throw Error('network'); }));
  const text = readdirSync(meter.dir).map(f => readFileSync(join(meter.dir, f), 'utf8')).join('');
  assert.doesNotMatch(text, /private meeting|private-key|Bearer/);
  const summary = meter.summary();
  assert.equal(summary.calls, 2); assert.equal(summary.failures, 1); assert.equal(summary.unpriced, 1);
  assert.equal(summary.inputTokens, 100);
});

test('meeting runtime snapshot has a fresh PID and a durable metering start', t => {
  const dir = mkdtempSync(join(tmpdir(), 'meeting-health-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const meter = new UsageMeter(join(dir, 'api-usage'));
  const timer = startRuntimeMonitor({ getConnectionStatus: () => ({ state: 'connected' }) }, { meter, directory: dir });
  if (timer) clearInterval(timer);
  const snapshot = JSON.parse(readFileSync(join(dir, 'monitor-runtime.json'), 'utf8'));
  assert.equal(snapshot.pid, process.pid); assert.equal(snapshot.connection, 'connected');
  assert.ok(Date.now() - snapshot.observedAt < 2000);
  const timer2 = startRuntimeMonitor({ getConnectionStatus: () => ({ state: 'disconnected' }) }, { meter, directory: dir });
  if (timer2) clearInterval(timer2);
  const after = JSON.parse(readFileSync(join(dir, 'monitor-runtime.json'), 'utf8'));
  assert.equal(after.meteredSince, snapshot.meteredSince); assert.equal(after.connection, 'disconnected');
});
