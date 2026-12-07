import test from 'node:test';
import assert from 'node:assert/strict';

import {
  collectFoodailyDailySeeds,
  parseFoodailyDailyEntries,
  parseFoodailyDailyIndex,
} from '../src/editorial-sources.js';

const indexFixture = `
[每日早报 | 伊利品质升级](https://www.foodaily.com/index.php/dailies/1131)
食品人的资讯早餐
2026.08.04
[每日早报 | 雀巢咖啡推新](https://www.foodaily.com/index.php/dailies/1130)
食品人的资讯早餐
2026.08.03
`;

const pageFixture = `
[1. 雀巢咖啡1+2推出生椰拿铁](https://www.foodaily.com/index.php/newsflashes/20973)

7月31日，雀巢咖啡推出新品。（来源：新京报）[原文链接](https://www.bjnews.com.cn/detail/1.html)

[2. 星巴克中国升级兴趣社区空间](https://www.foodaily.com/index.php/newsflashes/20974)

7月31日，星巴克中国宣布升级门店空间。（来源：界面新闻）[原文链接](https://www.jiemian.com/article/1.html)
`;

test('parses dated Foodaily daily index entries', () => {
  assert.deepEqual(parseFoodailyDailyIndex(indexFixture), [
    {
      title: '每日早报 | 伊利品质升级',
      url: 'https://www.foodaily.com/index.php/dailies/1131',
      date: '2026-08-04',
    },
    {
      title: '每日早报 | 雀巢咖啡推新',
      url: 'https://www.foodaily.com/index.php/dailies/1130',
      date: '2026-08-03',
    },
  ]);
});

test('extracts Foodaily entries and their original sources', () => {
  const entries = parseFoodailyDailyEntries(pageFixture);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].originalUrl, 'https://www.bjnews.com.cn/detail/1.html');
  assert.match(entries[1].summary, /星巴克中国宣布升级门店空间/);
});

test('collects only Foodaily pages inside the report window', async () => {
  const fetchImpl = async (url) => ({
    ok: true,
    text: async () => url.endsWith('/dailies') ? indexFixture : pageFixture,
  });
  const context = await collectFoodailyDailySeeds('2026-08-04', { fetchImpl });
  assert.match(context, /Foodaily 每日早报｜2026-08-04/);
  assert.match(context, /原始来源：https:\/\/www\.bjnews\.com\.cn\/detail\/1\.html/);
});
