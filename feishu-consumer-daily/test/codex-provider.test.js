import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildCodexArgs,
  buildSanitizedCodexEnv,
  runPrimaryWithFallback,
  resolveCodexBinary,
  CODEX_APP_BINARIES,
} from '../src/codex-provider.js';

test('recovers the app binary relocation while respecting explicit custom installations', () => {
  const [current, legacy] = CODEX_APP_BINARIES;
  assert.equal(resolveCodexBinary(legacy, { isExecutable: p => p === current, pathEnv: '' }), current);
  assert.equal(resolveCodexBinary('/custom/codex', { isExecutable: p => p === '/custom/codex', pathEnv: '' }), '/custom/codex');
  assert.throws(() => resolveCodexBinary('/missing/codex', { isExecutable: p => p === current }), /CODEX_BIN/);
  assert.equal(resolveCodexBinary('', { isExecutable: p => p === '/local/bin/codex', pathEnv: '/local/bin:/usr/bin' }), '/local/bin/codex');
  assert.throws(() => resolveCodexBinary('', { isExecutable: () => false, pathEnv: '' }), /未找到/);
});

test('pins Codex to live search, gpt-5.6-sol, medium reasoning and read-only execution', () => {
  const args = buildCodexArgs();
  assert.deepEqual(args.slice(0, 4), ['--search', '-a', 'never', 'exec']);
  assert.equal(args[args.indexOf('--model') + 1], 'gpt-5.6-sol');
  assert.ok(args.includes('model_reasoning_effort="medium"'));
  assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
  assert.ok(args.includes('--ephemeral'));
  assert.ok(args.includes('--ignore-user-config'));
  assert.ok(args.includes('--ignore-rules'));
});

test('can disable duplicate web search when curated source material is supplied', () => {
  const args = buildCodexArgs({ webSearch: false });
  assert.equal(args.includes('--search'), false);
  assert.deepEqual(args.slice(0, 3), ['-a', 'never', 'exec']);
});

test('does not pass bot or provider secrets to Codex', () => {
  const safe = buildSanitizedCodexEnv({
    HOME: '/Users/test',
    USER: 'test',
    PATH: '/usr/bin:/bin',
    FEISHU_APP_SECRET: 'secret',
    LLM_API_KEY: 'llm-secret',
    SEARCH_API_KEY: 'search-secret',
    OPENAI_API_KEY: 'openai-secret',
  });
  assert.equal(safe.HOME, '/Users/test');
  assert.equal(safe.FEISHU_APP_SECRET, undefined);
  assert.equal(safe.LLM_API_KEY, undefined);
  assert.equal(safe.SEARCH_API_KEY, undefined);
  assert.equal(safe.OPENAI_API_KEY, undefined);
});

test('uses the API fallback only when the Codex primary fails', async () => {
  let fallbackCalls = 0;
  const result = await runPrimaryWithFallback(
    async () => {
      throw new Error('quota exhausted');
    },
    async () => {
      fallbackCalls += 1;
      return 'fallback report';
    },
  );
  assert.equal(result, 'fallback report');
  assert.equal(fallbackCalls, 1);

  const primaryResult = await runPrimaryWithFallback(
    async () => 'codex report',
    async () => {
      fallbackCalls += 1;
      return 'unused';
    },
  );
  assert.equal(primaryResult, 'codex report');
  assert.equal(fallbackCalls, 1);
});
