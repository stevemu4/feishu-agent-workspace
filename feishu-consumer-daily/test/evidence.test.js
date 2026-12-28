import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArticle, collectEvidence, assertPublicUrl, isPublicAddress, isPermittedDns } from '../src/article-evidence.js';
import { renderEvidenceReport, validateSelection, filterSelection, articleQuotes } from '../src/evidence-editor.js';
import { classifySourceUrl } from '../src/source-quality.js';

const evidence = [{ id: 'E1', url: 'https://www.foodaily.com/newsflashes/1', title: '瑞幸上新', publishedAt: '2026-09-04', body: '9月4日，瑞幸宣布推出桂花拿铁，并在中国内地门店同步上市。' }];
const selection = { items: [{ sourceId: 'E1', brand: '瑞幸', category: 'tea', action: '新品上新', productName:'桂花拿铁', fact: evidence[0].body, eventDate: '2026-09-04', dateQuote: evidence[0].body }], focusId: 'E1', followupIds: ['E1'] };
test('rejects list, search and category pages but retains concrete articles', () => {
  for (const url of ['https://www.ebrun.com/newest','https://www.foodaily.com/index.php/dailies','https://example.com/search?q=x','https://example.com/category/drinks']) assert.equal(classifySourceUrl(url).level, 'homepage');
  assert.equal(classifySourceUrl(evidence[0].url).level, 'article');
});
test('extracts publication metadata and article body instead of treating snippet dates as evidence', () => {
  const a = parseArticle('<html><meta property="article:published_time" content="2026-09-04T09:00:00+08:00"><h1>新品</h1><article>可靠正文</article></html>', evidence[0].url);
  assert.equal(a.publishedAt, '2026-09-04'); assert.equal(a.body, '可靠正文');
  assert.equal(parseArticle('Title: 新品\nMarkdown Content:\n谈论2026-09-04的历史情况。', evidence[0].url).publishedAt, '');
});
test('empty, undated, future and stale retrieved articles never reach model generation', async () => {
  for (const publishedAt of ['', '2026-09-06', '2026-08-01']) await assert.rejects(collectEvidence(`URL：${evidence[0].url}`, '2026-09-05', { fetchArticleImpl: async () => ({ ...evidence[0], publishedAt }) }), /没有取得可核验原文/);
});
test('source-bound renderer retains dates and cannot invent summary facts', () => {
  const report = renderEvidenceReport(selection, evidence, '2026-09-05');
  assert.match(report, /2026-09-04报道/); assert.match(report, /样本有限/); assert.doesNotMatch(report, /SHEIN|天猫/);
  assert.throws(() => validateSelection({ ...selection, followupIds: ['invented'] }, evidence, '2026-09-05'), /正文之外/);
});
test('rejects altered numbers, unknown URLs, false dates and duplicated articles', () => {
  const clone = () => JSON.parse(JSON.stringify(selection));
  let s = clone(); s.items[0].fact += '增长100%'; assert.throws(() => validateSelection(s, evidence, '2026-09-05'), /连续摘录/);
  s = clone(); s.items[0].sourceId = 'invented'; assert.throws(() => validateSelection(s, evidence, '2026-09-05'), /已采集原文/);
  s = clone(); s.items[0].eventDate = '2026-09-05'; assert.throws(() => validateSelection(s, evidence, '2026-09-05'), /日期缺少/);
  s = clone(); s.items.push(s.items[0]); assert.throws(() => validateSelection(s, evidence, '2026-09-05'), /重复/);
});
test('platform channels cannot appear in tea even with a valid source', () => {
  const body = '9月4日，TikTok Shop宣布调整中国商家跨境业务入驻规则。';
  const e = [{ ...evidence[0], body }];
  const s = { ...selection, items: [{ ...selection.items[0], brand: 'TikTok Shop', action: '渠道政策', fact: body, eventDate: '', dateQuote: '' }] };
  assert.throws(() => validateSelection(s, e, '2026-09-05'), /非现制/);
  s.items[0].category = 'fmcg'; assert.doesNotThrow(() => validateSelection(s, e, '2026-09-05'));
});
test('reader blocks internal targets including mapped IPs; proxy DNS exception is narrowly scoped', () => {
  for (const url of ['http://example.com','https://127.0.0.1','https://[::1]','https://[::ffff:127.0.0.1]','https://user:pass@example.com']) assert.throws(() => assertPublicUrl(url));
  assert.equal(isPublicAddress('192.168.0.1'), false);
  assert.equal(isPermittedDns('198.18.1.1', 'www.foodaily.com', false), false);
  assert.equal(isPermittedDns('198.18.1.1', 'www.foodaily.com', true), true);
  assert.equal(isPermittedDns('198.18.1.1', 'attacker.example', true), false);
  assert.equal(isPermittedDns('127.0.0.1', 'www.foodaily.com', true), false);
});

test('Foodaily date card and relative time agree, and next-article text is excluded', () => {
  const html = '<html><div class="date-card"><span class="month">09月</span><span class="day">02</span></div><div class="title">新品标题</div><div class="time">4天前</div><div class="message"><pre>这是当前文章正文，不应混入下一篇推荐。</pre></div><div>下一篇 完全无关消息</div></html>';
  const parsed = parseArticle(html, evidence[0].url, Date.parse('2026-09-06T10:00:00+08:00'));
  assert.equal(parsed.publishedAt, '2026-09-02');
  assert.equal(parsed.body, '这是当前文章正文，不应混入下一篇推荐。');
  assert.equal(parseArticle(html.replace('4天前','5天前'), evidence[0].url, Date.parse('2026-09-06T10:00:00+08:00')).publishedAt, '');
});
test('selects immutable quote IDs and quarantines bad items instead of discarding valid ones', () => {
  const s = structuredClone(selection); s.items[0].quoteId = articleQuotes(evidence[0].body)[0].quoteId; delete s.items[0].fact;
  assert.match(renderEvidenceReport(s, evidence, '2026-09-05'), /瑞幸宣布推出/);
  s.items.push({ ...s.items[0], sourceId: 'bad' });
  const filtered = filterSelection(s, evidence, '2026-09-05');
  assert.equal(filtered.selection.items.length, 1); assert.equal(filtered.rejected.length, 1);
});
