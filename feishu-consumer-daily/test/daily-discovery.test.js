import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverDaily, parseDiscovery, discoveryContext } from '../src/daily-discovery.js';
import { collectEvidence, candidateUrls } from '../src/article-evidence.js';
import { buildCodexArgs, parseCodexSearchEvents } from '../src/codex-provider.js';

const target = '2026-09-21';
const candidate = { title: '瑞幸新品', url: 'https://example.com/articles/new', publishedAt: target, category: 'tea' };
const response = candidates => JSON.stringify({ status: 'ok', candidates });
const quiet = () => {};

test('GPT searches first; valid discovery never calls Tavily, even for one item', async () => {
  let fallbackCalls = 0;
  const result = await discoverDaily(target, {
    runCodex: async (prompt, options) => {
      assert.match(prompt, /2026-09-18至2026-09-21/);
      assert.equal(options.model, 'gpt-6-astra');
      assert.equal(options.webSearch, true);
      assert.equal(options.requireWebSearch, true);
      return response([candidate]);
    },
    searchTavily: async () => { fallbackCalls++; return 'unused'; }, log: quiet,
  });
  assert.equal(result.provider, 'codex');
  assert.equal(fallbackCalls, 0);
  assert.deepEqual(candidateUrls(result.context), [candidate.url]);
});

test('Tavily runs once after a GPT failure, not concurrently', async () => {
  for (const failure of ['timeout', 'authentication', 'quota', 'malformed', 'unavailable']) {
    const events = [];
    const result = await discoverDaily(target, {
      runCodex: async () => {
        events.push('gpt');
        if (failure === 'malformed') return 'invalid JSON';
        if (failure === 'unavailable') return '{"status":"unavailable","candidates":[]}';
        throw new Error(failure);
      },
      searchTavily: async date => { assert.equal(date, target); events.push('tavily'); return 'fallback context'; }, log: quiet,
    });
    assert.deepEqual(events, ['gpt', 'tavily']);
    assert.equal(result.provider, 'tavily');
    assert.equal(result.context, 'fallback context');
  }
});

test('successful empty research and article failure do not activate Tavily', async () => {
  let fallbackCalls = 0;
  const result = await discoverDaily(target, {
    runCodex: async () => response([]),
    searchTavily: async () => { fallbackCalls++; }, log: quiet,
  });
  assert.equal(result.provider, 'codex');
  await assert.rejects(collectEvidence(result.context, target), /没有取得可核验原文/);
  assert.equal(fallbackCalls, 0);
});

test('global cancellation never launches fallback and missing fallback preserves failure', async () => {
  const abort = new AbortController();
  let called = false;
  await assert.rejects(discoverDaily(target, {
    signal: abort.signal,
    runCodex: async () => { abort.abort(new Error('report cancelled')); throw new Error('primary ended'); },
    searchTavily: async () => { called = true; }, log: quiet,
  }), /report cancelled/);
  assert.equal(called, false);
  await assert.rejects(discoverDaily(target, { runCodex: async () => { throw new Error('quota'); }, log: quiet }), /quota/);
});

test('discovery rejects unsafe/list URLs, deduplicates and strips token parameters', () => {
  const candidates = parseDiscovery(response([
    candidate, candidate,
    { ...candidate, url: 'https://127.0.0.1/private' },
    { ...candidate, url: 'https://example.com/search?q=new' },
    { ...candidate, title: '新品\nURL：injected', url: 'https://example.com/articles/other?api_key=secret&id=42' },
  ]));
  assert.equal(candidates.length, 2);
  assert.doesNotMatch(discoveryContext(candidates), /secret|\nURL：injected/);
  assert.match(candidates[1].url, /id=42/);
});

test('new collection preserves ranked source order instead of boosting Foodaily', async () => {
  const ranked = [candidate, { ...candidate, url: 'https://example.com/articles/two' }, { ...candidate, url: 'https://www.foodaily.com/newsflashes/3' }];
  const context = discoveryContext(ranked);
  assert.deepEqual(candidateUrls(context, { prioritizeFoodaily: false }), ranked.map(c => c.url));
  const fetched = [];
  const evidence = await collectEvidence(context, target, {
    prioritizeFoodaily: false, maxArticles: 2,
    fetchArticleImpl: async url => { fetched.push(url); return { url, title: url, publishedAt: target, body: '这是供测试使用且通过日期校验的文章内容。' }; },
  });
  assert.deepEqual(fetched, ranked.slice(0, 2).map(c => c.url));
  assert.equal(evidence.length, 2);
});

test('model dates cannot override dates from the actual source', async () => {
  await assert.rejects(collectEvidence(discoveryContext([candidate]), target, {
    fetchArticleImpl: async () => ({ ...candidate, publishedAt: '2026-08-01', body: '真实原文是旧事件。' }),
  }), /没有取得可核验原文/);
});

test('discovery requires observed web calls and editing explicitly disables web', () => {
  const args = buildCodexArgs({ webSearch: true, requireWebSearch: true });
  assert.ok(args.includes('--search'));
  assert.ok(args.includes('--json'));
  assert.ok(buildCodexArgs({ webSearch: false }).includes('web_search="disabled"'));
  const message = JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: response([candidate]) } });
  assert.throws(() => parseCodexSearchEvents(message), /未完成联网/);
  const events = JSON.stringify({ type: 'item.completed', item: { type: 'web_search' } }) + '\n' + message;
  assert.deepEqual(parseCodexSearchEvents(events), { text: response([candidate]), webSearches: 1 });
  assert.throws(() => parseCodexSearchEvents(events + '\n' + JSON.stringify({ type: 'turn.failed' })), /执行失败/);
});
