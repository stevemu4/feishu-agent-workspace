import test from 'node:test';
import assert from 'node:assert/strict';
import { articleQuotes, validateSelection, filterSelection, renderEvidenceReport } from '../src/evidence-editor.js';
import { buildSummaryPrompt, validateSummary } from '../src/daily-summary.js';
import { dailyTiming } from '../src/daily-timing.js';

const date = '2026-09-21';
const body = '资讯快讯数据视频专题活动关于我们 瑞幸新品 Foodaily每日食品**|**2026-09-21 15:05:24 分享到： 9月21日，瑞幸咖啡联动IP推出秋季限定新品。其中秋山楂美式搭配沃柑，并点缀门店鲜切柠檬片。目前新品在全国门店上线，售价22元/大杯。（来源：瑞幸咖啡） 转载之前请先阅读转载说明 上一篇下一篇 24小时热榜 古茗半年报有增长';
const evidence = [{ id: 'E1', url: 'https://example.com/news/tea', publishedAt: date, body }];
const selection = { items: [{ sourceId: 'E1', brand: '瑞幸咖啡', category: 'tea', action: '品牌联名', quoteIds: ['Q1','Q3'], eventDate: date, dateQuote: '9月21日，瑞幸咖啡联动IP推出秋季限定新品。' }], focusId: 'E1' };
const summary = {
  focus: { text: '瑞幸咖啡将IP联名与秋季新品同时推出，值得关注活动内容如何承接到具体产品。', sources: ['E1'] },
  observation: { text: '本期新品把联名和季节口味组合呈现，并明确标注了售价。', sources: ['E1'] },
  idea: { text: '可尝试把联名内容与季节新品放在同一张菜单上，测试顾客对产品信息的理解。', sources: ['E1'] },
  followup: { text: '继续核实新品活动持续多久，以及门店是否提供联名相关物料。', sources: ['E1'] },
};

test('real navigation prefix and adjacent news are excluded while price facts remain', () => {
  const quotes = articleQuotes(body);
  assert.equal(quotes.length, 3);
  assert.match(quotes[0].text, /^9月21日，瑞幸/);
  assert.match(quotes[2].text, /22元/);
  assert.doesNotMatch(JSON.stringify(quotes), /资讯快讯|关于我们|分享到|24小时|古茗|原文链接/);
  const metadata = articleQuotes('古茗首店 来源： 紫牛新闻 2026-09-20 14:54:00 9月19日，古茗全国首家鲜享店于南京正式亮相。');
  assert.match(metadata[0].text, /^9月19日/);
});

test('multiple bound quotes retain useful price/channel details without allowing invented facts', () => {
  const valid = validateSelection(selection, evidence, date);
  assert.match(valid.items[0].fact, /22元/);
  assert.doesNotMatch(valid.items[0].fact, /分享到/);
  const invalid = structuredClone(selection); invalid.items[0].quoteIds.push('Q999');
  assert.throws(() => validateSelection(invalid, evidence, date), /连续摘录/);
  invalid.items[0].quoteIds = ['Q1','Q1'];
  assert.throws(() => validateSelection(invalid, evidence, date), /不重复/);
});

test('Sina repeated headlines and PR syndication recommendations never become article quotes', () => {
  const sina = '喜茶还没开门就排上百人！新浪财经APP 注册 登录 喜茶还没开门就排上百人！2026年09月21日 16:30 北京商报 语音播报 缩小字体 放大字体 微博 微信 分享 0 腾讯QQ QQ空间 9月19日，喜茶北京三里屯太古里店在重装升级后焕新回归。此次门店推出限定冰淇淋产品供消费者选购。 相关新闻 加载中 点击加载更多 其他品牌新增门店消息。';
  const quotes = articleQuotes(sina);
  assert.equal(quotes.length, 2);
  assert.match(quotes[0].text, /^9月19日，喜茶/);
  assert.doesNotMatch(JSON.stringify(quotes), /新浪财经|排上百人|其他品牌/);
  const pr = articleQuotes('太太乐开展产品主题传播并在零售终端设置互动体验。 消息来源：太太乐 相关推荐 旧日行业新闻和相关活动。');
  assert.equal(pr.length, 1);
});

test('secondary selected quote dates are checked, not just the first sentence', () => {
  const e = [{ ...evidence[0], body: body + '\n9月1日，瑞幸咖啡推出早秋限定新品并在全国门店发售。' }];
  // Use a standalone fixture without the discarded article footer.
  e[0].body = '9月21日，瑞幸咖啡上新秋季限定饮品并开放销售。9月1日，瑞幸咖啡推出另一款限定新品并在全国门店发售。';
  const s = structuredClone(selection); s.items[0].quoteIds = ['Q1','Q2'];
  assert.throws(() => validateSelection(s, e, date), /事件超出日期窗口/);
});

test('summary is based only on accepted facts and produces actual observations and questions', () => {
  const { items } = validateSelection(selection, evidence, date);
  const prompt = buildSummaryPrompt(items, date);
  assert.match(prompt, /22元/);
  assert.doesNotMatch(prompt, /资讯快讯/);
  assert.doesNotThrow(() => validateSummary(summary, items));
  const report = renderEvidenceReport(selection, evidence, date, summary);
  assert.match(report, /【本期观察】/);
  assert.match(report, /活动持续多久/);
  assert.doesNotMatch(report, /赢家打法|具体事实见上文|的后续进展/);
});

test('summary rejects removed sources, unsupported numbers, empty templates and claimed success', () => {
  const { items } = validateSelection(selection, evidence, date);
  for (const mutate of [
    s => { s.focus.sources = ['rejected-story']; },
    s => { s.observation.text = '瑞幸咖啡新品在全国门店推出，销量增长了30%。'; },
    s => { s.idea.text = '该活动验证成功，证明了联名能够带动销量增长。'; },
    s => { s.followup.text = '关注瑞幸咖啡的品牌联名的后续进展。'; },
  ]) {
    const s = structuredClone(summary); mutate(s);
    assert.throws(() => validateSummary(s, items));
  }
  const mixed = structuredClone(selection); mixed.items.push({ ...mixed.items[0], sourceId: 'bad' });
  const { selection: filtered } = filterSelection(mixed, evidence, date);
  assert.equal(filtered.items.length, 1);
  assert.doesNotMatch(buildSummaryPrompt(validateSelection(filtered, evidence, date).items, date), /"sourceId":"bad"/);
});

test('daily discovery gets ten minutes independently of legacy caps and preparation leaves full budget', () => {
  const limits = dailyTiming({ CODEX_TIMEOUT_MS: '480000', REPORT_TOTAL_TIMEOUT_MS: '420000' });
  assert.equal(limits.discoveryTimeoutMs, 600000);
  assert.equal(limits.totalTimeoutMs, 1200000);
  assert.equal(limits.leadMinutes, 21);
  assert.equal(dailyTiming({ DAILY_DISCOVERY_TIMEOUT_MS: '600000', DAILY_REPORT_TOTAL_TIMEOUT_MS: '420000' }).totalTimeoutMs, 960000);
});
