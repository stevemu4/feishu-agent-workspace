import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
Object.assign(process.env, { FEISHU_APP_ID: 'test', FEISHU_APP_SECRET: 'test', LLM_API_KEY: 'test' });
const { isHelpRequest } = await import('../src/handlers/messageContent.js');

const message = (text, id = 'om_help') => ({
  message_id: id, chat_id: 'oc_help', chat_type: 'p2p',
  message_type: 'text', content: JSON.stringify({ text })
});

test('help accepts only complete text commands, including whitespace and English aliases', () => {
  for (const text of ['帮助', '/帮助', 'help', '/help', ' HELP \n']) assert.equal(isHelpRequest(message(text)), true);
  for (const text of ['请帮助我', 'help me', '合同帮助说明', '', null]) assert.equal(isHelpRequest(message(text)), false);
  assert.equal(isHelpRequest({ ...message('帮助'), content: 'invalid json' }), false);
  assert.equal(isHelpRequest({ ...message('帮助'), message_type: 'post' }), false);
});

test('real handler queues one help reply, preserves isolation, and never calls the model', async (t) => {
  const cwd = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contract-help-'));
  process.chdir(dir);
  Object.assign(process.env, { FEISHU_APP_ID: 'test', FEISHU_APP_SECRET: 'test', LLM_API_KEY: 'test' });
  const { config } = await import('../src/config.js');
  const { getClient } = await import('../src/feishu/client.js');
  const { onMessage, startReviewQueue, stopReviewQueue } = await import('../src/handlers/onMessage.js');
  const originalWhitelist = config.feishu.chatWhitelist;
  t.after(() => {
    stopReviewQueue(); config.feishu.chatWhitelist = originalWhitelist;
    process.chdir(cwd); fs.rmSync(dir, { recursive: true, force: true });
  });
  const send = t.mock.method(getClient().im.v1.message, 'create', async () => ({ code: 0, data: { message_id: 'om_reply' } }));
  const network = t.mock.method(globalThis, 'fetch', () => { throw new Error('help must not call an external API'); });
  const event = { sender: { sender_type: 'user' }, message: message('帮助') };
  assert.equal(onMessage(event), undefined);
  onMessage(event);
  const queue = startReviewQueue();
  for (let i = 0; queue.active.size && i < 100; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(queue.active.size, 0);
  assert.equal(send.mock.callCount(), 1);
  const request = send.mock.calls[0].arguments[0];
  assert.equal(request.data.receive_id, 'oc_help');
  assert.equal(request.data.uuid, 'om_help-capability');
  const card = JSON.parse(request.data.content);
  assert.match(card.header.title.content, /使用帮助/);
  assert.match(JSON.stringify(card), /DOCX/);
  assert.match(JSON.stringify(card), /扫描件/);
  const jobs = fs.readdirSync('data/review-jobs').map(f => JSON.parse(fs.readFileSync(path.join('data/review-jobs', f))));
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].status, 'done');
  assert.equal(jobs[0].outcome, 'help');
  // Successful jobs deliberately clear their payloads, retaining a dedupe tombstone.
  assert.deepEqual(jobs[0].steps, {});
  assert.equal(fs.existsSync('data/records.jsonl'), false);
  config.feishu.chatWhitelist = new Set(['oc_allowed']);
  onMessage({ ...event, message: { ...message('帮助', 'om_blocked'), chat_type: 'group' } });
  onMessage({ ...event, sender: { sender_type: 'app' }, message: message('帮助', 'om_bot') });
  onMessage({ ...event, message: message('请帮助我看看', 'om_normal') });
  assert.equal(queue.jobs.size, 1);
  assert.equal(send.mock.callCount(), 1);
  assert.equal(network.mock.callCount(), 0);
});
