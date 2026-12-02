import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildWeiboHistorySection,
  normalizeWeiboSnapshotItems,
  summarizeWeiboSnapshots,
} from '../src/weibo-history.js';

test('normalizes and deduplicates weibo snapshot items', () => {
  const items = normalizeWeiboSnapshotItems([
    { title: ' 热点 A ', url: 'https://s.weibo.com/a', rank: 2, heat: 10 },
    { title: '热点 A', url: 'https://s.weibo.com/a2', rank: 3, heat: 20 },
    { title: '', url: 'https://s.weibo.com/b' },
  ]);
  assert.deepEqual(items, [{
    title: '热点 A',
    url: 'https://s.weibo.com/a',
    rank: 2,
    heat: 10,
  }]);
});

test('summarizes persistent topics ahead of one-off spikes', () => {
  const summary = summarizeWeiboSnapshots([
    {
      capturedAt: '2026-07-27T00:00:00.000Z',
      items: [
        { title: '持续话题', url: 'https://s.weibo.com/persistent', rank: 5, heat: 100 },
        { title: '一次登顶', url: 'https://s.weibo.com/spike', rank: 1, heat: 999 },
      ],
    },
    {
      capturedAt: '2026-07-27T01:00:00.000Z',
      items: [{ title: '持续话题', url: 'https://s.weibo.com/persistent', rank: 3, heat: 200 }],
    },
  ], '2026-07-27', 5);
  assert.equal(summary.snapshotCount, 2);
  assert.equal(summary.topics[0].title, '持续话题');
  assert.equal(summary.topics[0].appearances, 2);
  assert.equal(summary.topics[0].bestRank, 3);
});

test('builds a transparent empty-history section', () => {
  const text = buildWeiboHistorySection({
    date: '2026-07-27',
    snapshotCount: 0,
    topics: [],
  });
  assert.match(text, /不输出伪造的历史榜单/);
});
