import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';

import { streamToBuffer } from '../src/feishu/files.js';
import { parseContractReviewJson } from '../src/llm/deepseek.js';
import { TtlDedupCache } from '../src/util/dedup.js';
import { AsyncLimiter } from '../src/util/limiter.js';
import { truncateText } from '../src/util/text.js';

test('preserves both the beginning and ending of long contracts', () => {
  const text = `BEGIN-${'x'.repeat(200)}-END`;
  const result = truncateText(text, 100);
  assert.ok(result.startsWith('BEGIN-'));
  assert.ok(result.endsWith('-END'));
  assert.ok(result.includes('省略中间部分'));
  assert.ok(result.length <= 100);
});

test('dedup entry can be released after a failed attempt', () => {
  const cache = new TtlDedupCache();
  assert.equal(cache.seen('om_1'), false);
  assert.equal(cache.seen('om_1'), true);
  cache.forget('om_1');
  assert.equal(cache.seen('om_1'), false);
});

test('every expired dedup entry can be processed again', (t) => {
  t.mock.method(Date, 'now', () => 1000);
  const cache = new TtlDedupCache({ ttlMs: 100 });
  cache.seen('first');
  cache.seen('second');
  cache.seen('third');
  t.mock.method(Date, 'now', () => 1101);
  assert.equal(cache.seen('second'), false);
  assert.equal(cache.seen('third'), false);
  assert.equal(cache.seen('second'), true);
});

test('contract review JSON requires evidence in every item', () => {
  const valid = JSON.stringify({
    title: '测试合同',
    items: [
      '合作期为一年。依据：合作期限',
      '费用按月支付。依据：支付条款',
      '违约金为合同额10%。依据：违约责任',
      '双方可提前30日终止。依据：终止条款',
    ],
  });
  assert.equal(parseContractReviewJson(valid).items.length, 4);
  assert.throws(() => parseContractReviewJson(valid.replace('依据：合作期限', '无依据')));
});

test('file buffering enforces the byte limit', async () => {
  await assert.rejects(
    () => streamToBuffer(Readable.from([Buffer.alloc(6), Buffer.alloc(6)]), 10),
    /文件超过大小限制/,
  );
});

test('limits concurrent contract reviews', async () => {
  const limiter = new AsyncLimiter(2);
  let active = 0;
  let peak = 0;
  await Promise.all([1, 2, 3, 4].map(() => limiter.run(async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
  })));
  assert.equal(peak, 2);
});
