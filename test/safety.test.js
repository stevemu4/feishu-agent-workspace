import assert from 'node:assert/strict';
import test from 'node:test';
import { AsyncLimiter } from '../src/util/limiter.js';
import { serializeError } from '../src/util/logger.js';
import { buildSummaryCard } from '../src/feishu/messages.js';

test('error serializer never emits bearer tokens or request headers', () => {
  const error = new Error('Request failed with status code 400');
  error.name = 'AxiosError';
  error.code = 'ERR_BAD_REQUEST';
  error.config = {
    url: 'https://open.feishu.cn/open-apis/im/v1/messages?token=abcdef1234567890abcdef',
    headers: { Authorization: 'Bearer t-g1049Exampled682emnopqrstuvwx' }
  };
  error.request = { _header: 'Authorization: Bearer t-g1049Exampled682emnopqrstuvwx' };
  error.response = { status: 400, data: { code: 230001, msg: 'invalid receive_id' } };
  const output = JSON.stringify(serializeError(error));
  assert.doesNotMatch(output, /t-g1049/);
  assert.doesNotMatch(output, /abcdef1234567890/);
  assert.match(output, /230001/);
  assert.match(output, /"status":400/);
});

test('limiter never exceeds its concurrency when a caller arrives during slot hand-off', async () => {
  // Sweep the microtask offset so one arrival lands between "slot released"
  // and "queued waiter resumes", whatever the engine's exact hop count is.
  for (let hops = 0; hops < 8; hops += 1) {
    const limiter = new AsyncLimiter(1);
    let active = 0;
    let peak = 0;
    const track = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
    };
    let finishFirst;
    const first = limiter.run(() => new Promise((resolve) => { finishFirst = resolve; }));
    const waiter = limiter.run(track);
    await new Promise((resolve) => setTimeout(resolve, 1));
    finishFirst();
    let chain = Promise.resolve();
    for (let index = 0; index < hops; index += 1) chain = chain.then(() => {});
    const late = chain.then(() => limiter.run(track));
    await Promise.all([first, waiter, late]);
    assert.equal(peak, 1, `concurrency exceeded with ${hops} microtask hops`);
    assert.equal(limiter.active, 0);
  }
});

test('summary card warns readers when the contract was truncated', () => {
  const card = buildSummaryCard({ title: '采购合同', items: ['付款：30 天。依据：第 3 条'], notifyOpenIds: [], truncated: true });
  assert.match(card, /仅审阅了开头与结尾/);
  const normal = buildSummaryCard({ title: '采购合同', items: ['付款：30 天。依据：第 3 条'], notifyOpenIds: [] });
  assert.doesNotMatch(normal, /仅审阅了开头与结尾/);
});
