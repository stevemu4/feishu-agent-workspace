import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const axios = require('axios');
import * as lark from '@larksuiteoapi/node-sdk';
import { parseArticle, decodeBody, looksGarbled, publishableUrl, fetchArticle } from '../src/article-evidence.js';
import { assertNoSecrets, findLeakedSecretKeys } from '../src/safe-log.js';
import { classifySendError } from '../src/delivery-state.js';
import { JobLedger, processJob } from '../src/job-ledger.js';

// "蜜雪冰城发布新品柠檬水" encoded as GBK.
const GBK_TITLE = Buffer.from('c3dbd1a9b1f9b3c7b7a2b2bcd0c2c6b7c4fbc3cacbae', 'hex');
function gbkPage() {
  const para = Buffer.from('3931d4c231b8d5a3acc3dbd1a9b1f9b3c7d0fbb2bcd4dac8abb9fac3c5b5eac9cfcfdfd0c2c6b7a1a3', 'hex'); // 9月18日，蜜雪冰城宣布在全国门店上线新品。
  return Buffer.concat([
    Buffer.from('<html><head><meta charset="gbk"><meta name="publishdate" content="2026-09-18"><title>'), GBK_TITLE,
    Buffer.from('</title></head><body><article><p>'), ...Array(8).fill(para), Buffer.from('</p></article></body></html>'),
  ]);
}

test('GBK pages are decoded instead of becoming mojibake evidence', () => {
  const raw = gbkPage();
  const broken = parseArticle(raw.toString('utf8'), 'https://finance.sina.com.cn/a.shtml');
  assert.equal(looksGarbled(broken.title) || looksGarbled(broken.body), true, 'old path is detectably garbled');
  const fixed = parseArticle(decodeBody(raw, 'text/html'), 'https://finance.sina.com.cn/a.shtml');
  assert.equal(fixed.title, '蜜雪冰城发布新品柠檬水');
  assert.match(fixed.body, /全国门店/);
  assert.equal(looksGarbled(fixed.body), false);
});

test('content-type charset wins and UTF-8 pages are unchanged', () => {
  assert.equal(decodeBody(Buffer.from('<p>喜茶</p>'), 'text/html; charset=utf-8'), '<p>喜茶</p>');
  assert.equal(decodeBody(GBK_TITLE, 'text/html; charset=GB2312'), '蜜雪冰城发布新品柠檬水');
});

test('a garbled direct read falls back to the reader instead of being cached', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-art-'));
  const reads = [];
  const html = (text) => `<html><head><meta name="publishdate" content="2026-09-18"><title>${text}</title></head><body><article>${text.repeat(20)}</article></body></html>`;
  const read = async (url) => {
    reads.push(url);
    return url.startsWith('https://r.jina.ai/')
      ? { url, text: `Title: 蜜雪冰城新品\nPublished Time: 2026-09-18\nMarkdown Content:\n${'蜜雪冰城在全国门店上线新品柠檬茶。'.repeat(20)}` }
      : { url, text: html('\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD') };
  };
  const article = await fetchArticle('https://www.jiemian.com/article/123.html', { cacheDir: dir, read });
  assert.equal(reads.length, 2);
  assert.equal(article.reader, 'jina');
});

test('access parameters are stripped from published evidence URLs', () => {
  assert.equal(publishableUrl('https://m.163.com/a.html?token=abc&id=7&utm_source=x#top'), 'https://m.163.com/a.html?id=7');
});

test('reports containing a configured secret are blocked before sending', () => {
  const env = { FEISHU_APP_SECRET: 'sEcReT-1234567', TAVILY_API_KEY: 'tvly-abcdefgh', PATH: '/usr/bin' };
  assert.deepEqual(findLeakedSecretKeys('正文 sEcReT-1234567 结束', env), ['FEISHU_APP_SECRET']);
  assert.throws(() => assertNoSecrets('key=tvly-abcdefgh', env), (e) => e.definiteFailure === true);
  assert.doesNotThrow(() => assertNoSecrets('普通日报 /usr/bin', env));
});

test('Feishu HTTP 400 from the real SDK is a definite failure, not an uncertain delivery', async (t) => {
  const quiet = Object.fromEntries(['error', 'warn', 'info', 'debug', 'trace'].map((k) => [k, () => {}]));
  const httpInstance = axios.create({ adapter: async config => {
    if (config.url.includes('tenant_access_token')) return { data: { code: 0, tenant_access_token: 'fake-token', expire: 7200 }, status: 200, headers: {}, config };
    throw new axios.AxiosError('simulated HTTP 400', axios.AxiosError.ERR_BAD_REQUEST, config, {}, { status: 400, data: { code: 230002 }, headers: {}, config });
  }});
  httpInstance.interceptors.response.use(response => response.data);
  const client = new lark.Client({ appId: 'a', appSecret: 'b', httpInstance, logger: quiet });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-ledger-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = Date.parse('2026-09-20T10:00:00+08:00');
  const ledger = new JobLedger(path.join(dir, 'jobs.json'), { now: () => now });
  ledger.ensure('daily:2026-09-19:x', { kind: 'daily', date: '2026-09-19' });
  const status = await processJob(ledger, 'daily:2026-09-19:x', {
    generate: async () => '消费日报｜2026-09-19\n内容',
    send: async (_report, uuid) => {
      try {
        await client.im.v1.message.create({ params: { receive_id_type: 'chat_id' }, data: { receive_id: 'oc_x', msg_type: 'text', content: '{"text":"x"}', uuid } });
      } catch (cause) { throw classifySendError(cause); }
    },
  });
  const job = ledger.get('daily:2026-09-19:x');
  assert.equal(status, 'retry_pending');
  assert.equal(job.sendingAt, null);
  assert.equal(job.error.status, 400);
  assert.ok(job.nextAttemptAt - now === 5 * 60000, 'daily rejection retries inside delivery window');
});

test('network errors and 5xx stay uncertain', () => {
  const timeout = Object.assign(new Error('timeout'), { code: 'ECONNABORTED' });
  assert.equal(classifySendError(timeout), timeout);
  const s500 = { response: { status: 502 } };
  assert.equal(classifySendError(s500), s500);
});
