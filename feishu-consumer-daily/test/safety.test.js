import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AsyncLimiter,
  TtlDedupCache,
  assertConsumerReportQuality,
  assertReportSources,
  assertSelfMediaReportSafety,
  extractAllowedUrls,
  extractSourceDateFromUrl,
  isValidDateString,
  mapWithConcurrency,
  sanitizeConsumerReportQuality,
  sanitizeSelfMediaReportSafety,
  withSingleFlight,
} from '../src/safety.js';

test('validates calendar dates strictly', () => {
  assert.equal(isValidDateString('2026-02-28'), true);
  assert.equal(isValidDateString('2026-02-31'), false);
});

test('dedup cache expires and stays bounded', () => {
  const cache = new TtlDedupCache({ ttlMs: 100, maxSize: 2 });
  assert.equal(cache.seen('a', 0), false);
  assert.equal(cache.seen('a', 50), true);
  assert.equal(cache.seen('a', 101), false);
});

test('rejects source URLs outside retrieval material', () => {
  const allowed = extractAllowedUrls([
    'URL：https://example.com/a',
    'Foodaily 条目：https://www.foodaily.com/index.php/newsflashes/1',
    '原始来源：https://example.com/original',
  ].join('\n'));
  assert.equal(allowed.size, 3);
  assert.doesNotThrow(() => assertReportSources('｜[来源](https://example.com/a)', allowed));
  assert.throws(() => assertReportSources('｜[来源](https://evil.example/x)', allowed));
});

test('rejects internal date wording, homepages, and excessive source reuse', () => {
  assert.throws(
    () => assertConsumerReportQuality(
      '①【品牌】目标日前后推出新品｜[来源](https://example.com/news/1)',
    ),
    /日期占位措辞/,
  );
  assert.throws(
    () => assertConsumerReportQuality(
      '①【品牌】推出新品｜[来源](https://example.com)',
    ),
    /不是具体文章页/,
  );
  assert.throws(
    () => assertConsumerReportQuality(
      '①【品牌】推出新品｜[来源](https://www.youtube.com/watch?v=test)',
    ),
    /发现型或用户内容来源不能作为消费日报最终事实来源/,
  );
  assert.throws(
    () => assertConsumerReportQuality([
      '①【品牌甲】推出新品｜[来源](https://example.com/news/1)',
      '②【品牌乙】推出新品｜[来源](https://example.com/news/1)',
      '③【品牌丙】推出新品｜[来源](https://example.com/news/1)',
    ].join('\n')),
    /重复用于 3 条资讯/,
  );
});

test('accepts a concise consumer report with article-level sources', () => {
  const report = [
    '消费日报｜2026-07-28',
    '🥤 茶饮行业上新动态',
    '①【品牌甲】7月28日推出新品｜[来源](https://example.com/news/1)',
    '📦 快消品牌信息资讯',
    '①【品牌乙】发布季度业绩｜[来源](https://example.com/news/2)',
  ].join('\n');
  assert.doesNotThrow(() => assertConsumerReportQuality(report));
});

test('rejects packaged drinks and restaurant desserts in the tea section', () => {
  const report = `消费日报｜2026-08-03
🥤 茶饮行业上新动态
①【元气森林】上新白桦苏打水：8月3日发布新品｜[来源](https://example.com/news/2026-08-03/a)
②【DQ】联名奥利奥：8月3日发布冰淇淋新品｜[来源](https://example.com/news/2026-08-03/b)
📦 快消品牌信息资讯
① 暂无可靠数据
📊 今日总结
【最值得关注】测试。`;
  assert.throws(
    () => assertConsumerReportQuality(report, '2026-08-03'),
    /非现制茶饮品牌被归入茶饮板块/,
  );
});

test('rejects definitive target-day claims backed only by much older announcement URLs', () => {
  const report = [
    '消费日报｜2026-07-30',
    '🥤 茶饮行业上新动态',
    '①【天津咖啡展】展会开幕：咖啡产业展在天津启幕｜[来源](https://example.com/2026-06-23/news/1)',
  ].join('\n');
  assert.throws(
    () => assertConsumerReportQuality(report, '2026-07-30'),
    /较早来源不足以证明目标日事件已发生/,
  );
  assert.doesNotThrow(() => assertConsumerReportQuality(
    report.replace('展会开幕：咖啡产业展在天津启幕', '展会计划：公告显示展会将于7月30日举办'),
    '2026-07-30',
  ));
  assert.throws(
    () => assertConsumerReportQuality(
      report.replace('展会开幕：咖啡产业展在天津启幕', '6月23日展会启幕：咖啡产业展在天津举行'),
      '2026-07-30',
    ),
    /较早来源不足以证明目标日事件已发生/,
  );
  assert.doesNotThrow(() => assertConsumerReportQuality(
    report.replace('展会开幕：咖啡产业展在天津启幕', '7月28日展会启幕：咖啡产业展在天津举行')
      .replace('2026-06-23', '2026-07-28'),
    '2026-07-30',
  ));
  assert.doesNotThrow(() => assertConsumerReportQuality(
    report.replace('展会开幕：咖啡产业展在天津启幕', '7月30日展会启幕：咖啡产业展在天津举行')
      .replace('2026-06-23', '2026-07-29'),
    '2026-07-30',
  ));
  assert.equal(
    extractSourceDateFromUrl('https://example.com/2026-06-23/news/1'),
    '2026-06-23',
  );
  assert.equal(
    extractSourceDateFromUrl('https://www.guancha.cn/economy/2025_08_07_785832.shtml'),
    '2025-08-07',
  );
  assert.throws(
    () => assertConsumerReportQuality(
      '①【美团外卖】8月1日上线奶茶活动｜[来源](https://www.guancha.cn/economy/2025_08_07_785832.shtml)',
      '2026-08-02',
    ),
    /较早来源不足以证明目标日事件已发生/,
  );
});

test('sanitizes repeated consumer sources instead of rejecting the whole report', () => {
  const repeatedSource = 'https://example.com/news/1';
  const report = [
    '消费日报｜2026-07-30',
    '🥤 茶饮行业上新动态',
    `①【品牌甲】推出新品一｜[来源](${repeatedSource})`,
    `②【品牌乙】推出新品二｜[来源](${repeatedSource})`,
    `③【品牌丙】推出新品三｜[来源](${repeatedSource})`,
    '📦 快消品牌信息资讯',
    '①【品牌丁】发布渠道动作｜[来源](https://example.com/news/2)',
    '📊 今日总结',
    '【最值得关注】品牌甲推出新品。',
  ].join('\n');
  const sanitized = sanitizeConsumerReportQuality(report);
  assert.doesNotMatch(sanitized, /品牌丙/);
  assert.match(sanitized, /① 【品牌甲】/);
  assert.match(sanitized, /② 【品牌乙】/);
  assert.match(sanitized, /📦 快消品牌信息资讯\n① 【品牌丁】/);
  assert.doesNotThrow(() => assertConsumerReportQuality(sanitized));
});

test('adds an explicit empty-section fallback after removing invalid consumer items', () => {
  const report = [
    '消费日报｜2026-07-30',
    '🥤 茶饮行业上新动态',
    '①【品牌甲】目标日期附近推出新品｜[来源](https://example.com/news/1)',
    '📦 快消品牌信息资讯',
    '①【品牌乙】发布新品｜[来源](https://example.com/news/2)',
    '📊 今日总结',
    '【整体信号】可靠资讯有限。',
  ].join('\n');
  const sanitized = sanitizeConsumerReportQuality(report);
  assert.match(sanitized, /🥤 茶饮行业上新动态\n① 暂无可靠数据/);
  assert.doesNotThrow(() => assertConsumerReportQuality(sanitized));
});

test('rejects declarative pending claims and unsafe disaster marketing', () => {
  const report = [
    '自媒体热点雷达｜2026-07-28｜截至 12:30',
    '🔥 今日最值得追',
    '①【地震】[热议待核] 发生5.8级地震｜建议切角：关联品牌应急产品｜[来源](https://www.baidu.com/s?wd=test)',
  ].join('\n');
  assert.throws(() => assertSelfMediaReportSafety(report), /自媒体安全校验失败/);
});

test('accepts a confirmed lead and cautiously worded pending item', () => {
  const report = [
    '自媒体热点雷达｜2026-07-28｜截至 12:30',
    '🔥 今日最值得追',
    '①【监管动态】[已证实] 权威媒体发布处罚信息｜建议切角：梳理合规要点｜[来源](https://www.news.cn/2026/a.html)',
    '②【新品讨论】[热议待核] 热榜线索显示相关讨论升温，具体信息待确认｜建议切角：持续观察官方回应｜[来源](https://www.weibo.com/topic/1)',
  ].join('\n');
  assert.doesNotThrow(() => assertSelfMediaReportSafety(report));
});

test('accepts planned wording for a pending self-media lead', () => {
  const report = [
    '自媒体热点雷达｜2026-07-30｜截至 18:50',
    '🔥 今日最值得追',
    '①【监管动态】[已证实] 权威媒体发布处罚信息｜建议切角：梳理合规要点｜[来源](https://www.news.cn/2026/a.html)',
    '②【新品预告】[热议待核] 页面显示品牌拟于近期发布新品，具体安排待确认｜建议切角：等待官方定档｜[来源](https://www.weibo.com/topic/1)',
  ].join('\n');
  assert.doesNotThrow(() => assertSelfMediaReportSafety(report));
});

test('sanitizes unsafe model output into a safe fallback', () => {
  const unsafe = [
    '自媒体热点雷达｜2026-07-28｜截至 12:30',
    '🔥 今日最值得追',
    '①【地震】[已证实] 发生5.8级地震｜建议切角：关联品牌应急产品｜[来源](https://www.baidu.com/s?wd=test)',
    '📰 时事与社会',
    '①【监管】[已证实] 权威部门发布通报｜建议切角：梳理合规信息｜[来源](https://www.news.cn/2026/a.html)',
    '②【洪水致20万人受灾】[热议待核] 造成20万人受灾｜建议切角：关联品牌救援产品｜[来源](https://www.weibo.com/topic/2)',
  ].join('\n');
  const safe = sanitizeSelfMediaReportSafety(unsafe);
  assert.match(safe, /🔥 今日最值得追\n① 暂无可靠数据/);
  assert.match(safe, /具体事实与数字待权威来源确认/);
  assert.doesNotMatch(safe, /20万人/);
  assert.match(safe, /不做商业借势/);
  assert.doesNotThrow(() => assertSelfMediaReportSafety(safe));
});

test('limits concurrent workers', async () => {
  let active = 0;
  let peak = 0;
  await mapWithConcurrency([1, 2, 3, 4], 2, async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
  });
  assert.equal(peak, 2);
});

test('coalesces identical in-flight work', async () => {
  const flights = new Map();
  let calls = 0;
  const action = async () => {
    calls += 1;
    return 'ok';
  };
  const [a, b] = await Promise.all([
    withSingleFlight(flights, 'same', action),
    withSingleFlight(flights, 'same', action),
  ]);
  assert.equal(a, 'ok');
  assert.equal(b, 'ok');
  assert.equal(calls, 1);
});

test('limits concurrent report generations', async () => {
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
