import test from 'node:test';
import assert from 'node:assert/strict';
import { readDeepseekPage } from '../src/deepseek-reader.js';
import { fetchArticle, parseArticle } from '../src/article-evidence.js';
import { articleQuotes } from '../src/evidence-editor.js';

const url = 'https://www.bbtnews.com.cn/2026/1019/608323.shtml';
const title = '喜茶茶坊门店落地深圳';
const content = `### ${title}\n\n出处：北京商报 作者：张天元 网编：郭缤璐 2026\\-10\\-19\n\n手机网页版 X 分享到微信朋友圈 打开微信，点击底部的“发现”，使用“扫一扫”即可将网页分享至朋友圈。\n\n北京商报讯（记者 张天元）10月19日，喜茶茶坊门店在深圳中心书城落地。门店推出鲜作茶食与茶冰淇淋两大系列新品，包含鲜切带皮薯条与盐酥鸡两款产品。`;
const options = { apiKey: 'test-key', baseUrl: 'https://api.deepseek.com', log: () => {}, fetchImpl: async (endpoint, request) => {
  assert.equal(endpoint, 'https://api.deepseek.com/v1/tools/fetch');
  assert.deepEqual(JSON.parse(request.body), { url });
  return { ok: true, json: async () => ({ title, content }) };
} };

test('native Fetch is a last reader; retrieved byline supplies date and normal quote checks still apply', async () => {
  let attempts = 0;
  const article = await fetchArticle(url, {
    read: async () => { attempts++; throw new Error('network unavailable'); },
    fallbackRead: source => readDeepseekPage(source, options),
  });
  assert.equal(attempts, 2);
  assert.equal(article.reader, 'deepseek');
  assert.equal(article.publishedAt, '2026-10-19');
  const quotes = articleQuotes(article.body);
  assert.ok(quotes.length > 0);
  assert.ok(quotes.every(q => article.body.includes(q.text)));
  assert.doesNotMatch(JSON.stringify(quotes), /扫一扫|网编|手机网页版/);
});

test('native Fetch does not import publication dates from search hints or narrative event dates', async () => {
  const raw = await readDeepseekPage(url, {
    ...options,
    fetchImpl: async () => ({ ok: true, json: async () => ({ title, publishedAt: '2026-10-19', content: `### ${title}\n\n品牌宣布将于2026年10月23日开店。` }) }),
  });
  assert.equal(parseArticle(raw.text, url).publishedAt, '');
  await assert.rejects(fetchArticle(url, { read: async () => { throw new Error('offline'); }, fallbackRead: async () => raw }), /不可核验/);
  await assert.rejects(readDeepseekPage('https://127.0.0.1/private', options), /公开/);
  await assert.rejects(readDeepseekPage(url, { ...options, baseUrl: 'https://elsewhere.example' }), /官方/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(readDeepseekPage(url, { ...options, signal: controller.signal }), /abort/i);
});
