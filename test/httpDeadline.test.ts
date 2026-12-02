import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultHttpInstance } from '@larksuiteoapi/node-sdk';
import { installFeishuHttpDeadline } from '../src/feishu/httpDeadline.ts';

test('Feishu transport aborts a stalled request and preserves caller cancellation', async () => {
  const id = installFeishuHttpDeadline(20);
  const keepAlive = setInterval(() => {}, 100);
  let aborted = false;
  try {
    await assert.rejects(defaultHttpInstance.request({url: 'https://example.invalid', timeout: 0,
      adapter: async config => {
        assert.equal(config.timeout, 20);
        return new Promise((_resolve, reject) => {
          config.signal!.addEventListener!('abort', () => { aborted = true; reject(new Error('transport aborted')); });
        });
      }
    }));
    assert.equal(aborted, true);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(defaultHttpInstance.request({url: 'https://example.invalid', signal: controller.signal,
      adapter: async () => { throw new Error('adapter must not run'); }
    }), /cancel/i);
  } finally {
    clearInterval(keepAlive);
    defaultHttpInstance.interceptors.request.eject(id);
  }
});
