import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifySourceUrl,
  filterDailySearchResults,
  prioritizeSearchResults,
} from '../src/source-quality.js';

test('classifies authoritative, discovery, article and homepage sources', () => {
  assert.equal(classifySourceUrl('https://www.news.cn/2026/a.html').level, 'authoritative');
  assert.equal(classifySourceUrl('https://www.baidu.com/s?wd=test').level, 'discovery');
  assert.equal(classifySourceUrl('https://www.youtube.com/watch?v=test').level, 'discovery');
  assert.equal(classifySourceUrl('https://example.com/news/1').level, 'article');
  assert.equal(classifySourceUrl('https://example.com/').level, 'homepage');
});

test('prioritizes authoritative sources before discovery links', () => {
  const results = prioritizeSearchResults([
    { url: 'https://www.baidu.com/s?wd=test', dateSignal: '强' },
    { url: 'https://www.news.cn/2026/a.html', dateSignal: '强' },
  ]);
  assert.equal(results[0].url, 'https://www.news.cn/2026/a.html');
});

test('daily reports keep only strong-date article sources', () => {
  const results = filterDailySearchResults([
    { url: 'https://example.com/news/1', dateSignal: '强' },
    { url: 'https://example.com/news/2', dateSignal: '候选' },
    { url: 'https://example.com', dateSignal: '强' },
  ]);
  assert.deepEqual(results, [
    { url: 'https://example.com/news/1', dateSignal: '强' },
  ]);
});
