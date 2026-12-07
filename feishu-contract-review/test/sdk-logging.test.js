import assert from 'node:assert/strict';
import test from 'node:test';
import { inspect } from 'node:util';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import * as lark from '@larksuiteoapi/node-sdk';
import { createSafeSdkLogger } from '../src/util/logger.js';

test('actual SDK token failure and request failure cannot bypass the sanitized logger', async () => {
  const appSecret = 'TEST_ONLY_APP_SECRET_7654321';
  const bearer = 'TEST_ONLY_BEARER_0123456789';
  const captured = [];
  const methods = ['log', 'info', 'warn', 'error', 'debug', 'trace'];
  const original = Object.fromEntries(methods.map(k => [k, console[k]]));
  const logger = createSafeSdkLogger((level, text) => captured.push(level + ':' + text));
  for (const method of methods) console[method] = (...args) => captured.push(inspect(args, { depth: 8 }));
  try {
    const client = new lark.Client({
      appId: 'test-no-network', appSecret, logger, loggerLevel: lark.LoggerLevel.debug,
      cache: { get: async () => undefined, set: async () => {} },
      httpInstance: {
        post: async (url, data) => { throw Object.assign(new Error('synthetic token request failure'), { config: { url, data }, code: 'TEST_TOKEN_FAILURE' }); },
        request: async (config) => { throw Object.assign(new Error('synthetic request failure'), { config, response: { status: 400, data: { code: 230001, msg: 'synthetic invalid request' } } }); },
      },
    });
    await client.im.v1.message.create({ params: { receive_id_type: 'chat_id' }, data: { receive_id: 'test-only', msg_type: 'text', content: '{}' } }).catch(() => {});
    const requestClient = new lark.Client({ appId: "test-request", appSecret, logger, disableTokenCache: true, loggerLevel: lark.LoggerLevel.info, httpInstance: { request: async config => { throw Object.assign(new Error("synthetic request failure"), { config, response: { status: 400, data: { code: 230001, msg: "synthetic invalid request" } } }); } } });
    await requestClient.request({ url: 'https://example.invalid/no-network', headers: { Authorization: 'Bearer ' + bearer } }).catch(() => {});
    logger.error([[{ config: { data: { app_secret: appSecret } }, request: { headers: { Authorization: bearer } } }]]);
    logger.warn('Authorization: Bearer short-token');
  } finally { Object.assign(console, original); }
  const output = captured.join('\n');
  assert.ok(!output.includes(appSecret));
  assert.ok(!output.includes(bearer));
  assert.ok(!output.includes('short-token'));
  assert.match(output, /TEST_TOKEN_FAILURE/);
  assert.match(output, /230001/);
});

test('Client, WSClient and EventDispatcher all use the sanitized SDK logger', async () => {
  const source = await readFile(new URL('../src/feishu/client.js', import.meta.url), 'utf8');
  // Wiring guard supplements the actual SDK failure test above.
  assert.match(source, /const baseConfig = \{[\s\S]*?logger: sdkLogger/);
  assert.match(source, /new lark.Client\(baseConfig\)/);
  assert.match(source, /new lark.WSClient\(baseConfig\)/);
  assert.match(source, /new lark.EventDispatcher\(\{ logger: sdkLogger/);
});
