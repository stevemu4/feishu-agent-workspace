import test from 'node:test';
import assert from 'node:assert/strict';

process.env.FEISHU_APP_ID ||= 'test';
process.env.FEISHU_APP_SECRET ||= 'test';
process.env.LLM_API_KEY ||= 'test';
const { onMessage } = await import('../src/handlers/onMessage.js');

test('event handler returns immediately so the WS ack is not held by the review', () => {
  const event = {
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_user' } },
    message: { message_id: 'om_ack_1', chat_id: 'oc_1', chat_type: 'p2p', message_type: 'text', content: '{"text":"hi"}' }
  };
  const result = onMessage(event);
  assert.equal(typeof result?.then, 'undefined');
});
