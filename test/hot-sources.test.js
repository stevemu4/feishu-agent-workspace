import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseBaiduHot,
  parseBilibiliPopular,
  parseDailyHotRoute,
  parseSocialBetaLatest,
  parseTapTapHot,
  parseWeiboHot,
} from '../src/hot-sources.js';

test('parseDailyHotRoute normalizes the local aggregator response', () => {
  const payload = {
    code: 200,
    title: '微博',
    data: [{
      id: '1',
      title: '测试热搜',
      desc: '只作为热度线索',
      hot: '12345',
      url: 'https://s.weibo.com/weibo?q=test',
    }],
  };
  assert.deepEqual(parseDailyHotRoute(payload, {
    route: 'weibo',
    label: '微博',
    categoryHint: '时事/娱乐/综合',
  }), [{
    source: 'DailyHot/微博',
    categoryHint: '时事/娱乐/综合',
    rank: 1,
    title: '测试热搜',
    url: 'https://s.weibo.com/weibo?q=test',
    summary: '只作为热度线索',
    heat: 12345,
  }]);
});

test('parseBaiduHot extracts ranked hot words and source URLs', () => {
  const html = '<!--s-data:{"data":{"cards":[{"content":[{"index":0,"word":"测试热点","url":"https://example.com/hot","desc":"热点摘要","hotScore":"123"}]}]}}-->';
  assert.deepEqual(parseBaiduHot(html), [{
    source: '百度热搜',
    categoryHint: '时事/综合',
    rank: 1,
    title: '测试热点',
    url: 'https://example.com/hot',
    summary: '热点摘要',
    heat: 123,
  }]);
});

test('parseBilibiliPopular extracts video metadata', () => {
  const payload = {
    code: 0,
    data: {
      list: [{
        bvid: 'BV1test',
        title: '游戏圈新梗',
        desc: '视频摘要',
        stat: { view: 1000, like: 80, reply: 20 },
      }],
    },
  };
  const [item] = parseBilibiliPopular(payload);
  assert.equal(item.url, 'https://www.bilibili.com/video/BV1test');
  assert.equal(item.engagement, 100);
  assert.equal(item.categoryHint, '娱乐/游戏/IP');
});

test('parseTapTapHot reads the public JSON-LD ranking', () => {
  const html = '<script type="application/ld+json">{"@type":"ItemList","name":"热门榜","itemListElement":[{"@type":"ListItem","position":1,"url":"https://www.taptap.cn/app/1","name":"测试游戏"}]}</script>';
  const [item] = parseTapTapHot(html);
  assert.equal(item.title, '测试游戏');
  assert.equal(item.rank, 1);
});

test('parseSocialBetaLatest extracts and deduplicates campaign links', () => {
  const html = [
    '<div class="tit"><a href="https://socialbeta.com/campaign/1">品牌 × IP 联名</a></div>',
    '<div class="tit"><a href="https://socialbeta.com/campaign/1">品牌 × IP 联名</a></div>',
  ].join('');
  const items = parseSocialBetaLatest(html);
  assert.equal(items.length, 1);
  assert.equal(items[0].categoryHint, '品牌/营销');
});

test('parseWeiboHot ignores ads and builds topic URLs', () => {
  const payload = {
    data: {
      realtime: [
        { word: '文娱热点', num: 99 },
        { word: '广告', is_ad: 1, num: 100 },
      ],
    },
  };
  const items = parseWeiboHot(payload);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, '文娱热点');
  assert.match(items[0].url, /^https:\/\/s\.weibo\.com\/weibo\?q=/);
});
