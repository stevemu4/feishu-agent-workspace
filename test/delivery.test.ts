import test from 'node:test';
import assert from 'node:assert/strict';
import { plainTextParts } from '../src/cards.ts';
import { matchesDeliveryContent, textMarker } from '../src/delivery.ts';
import { FeishuGateway } from '../src/feishu.ts';

test('plain replies hide identifiers and retain separate send UUIDs', () => {
  const [a] = plainTextParts('会议总结', '正文');
  const [b] = plainTextParts('会议总结', '正文');
  assert.deepEqual(a.card, { text: '会议总结\n\n正文' });
  assert.notEqual(a.uuid, b.uuid);
  assert.equal(a.marker, b.marker);
  assert.ok(matchesDeliveryContent(JSON.stringify(a.card), a.marker));
  assert.doesNotMatch(JSON.stringify(a.card), /纪要通知编号|text-sha256:/);
});

test('content recovery requires the entire decoded text', () => {
  const marker = textMarker('标题\n正文');
  assert.ok(matchesDeliveryContent('{ "text": "标题\\n正文" }', marker));
  assert.equal(matchesDeliveryContent(JSON.stringify({ text: '标题\n正文，更多' }), marker), false);
  assert.equal(matchesDeliveryContent('invalid JSON', marker), false);
  assert.equal(matchesDeliveryContent('{}', marker), false);
});

test('frozen legacy messages remain recoverable', () => {
  const marker = '纪要通知编号 legacy-uuid';
  assert.ok(matchesDeliveryContent(JSON.stringify({ text: `正文\n\n${marker}` }), marker));
  assert.equal(matchesDeliveryContent('{}', ''), false);
});

test('all long-message parts omit the visible marker and remain identifiable', () => {
  const parts = plainTextParts('会议总结', '正文🙂'.repeat(6000));
  assert.ok(parts.length > 1);
  assert.equal(new Set(parts.map(p => p.marker)).size, parts.length);
  for (const part of parts) {
    assert.doesNotMatch(JSON.stringify(part.card), /纪要通知编号|text-sha256:/);
    assert.ok(matchesDeliveryContent(JSON.stringify(part.card), part.marker));
  }
});

test('history recovery ignores older identical replies and human messages', async () => {
  const since = 1800000000123;
  const marker = textMarker('标题\n正文');
  const content = JSON.stringify({ text: '标题\n正文' });
  const item = (id: string, time: number, sender = 'app') => ({
    message_id: id, create_time: String(time), sender: { sender_type: sender }, body: { content },
  });
  let items = [item('old', since - 1), item('human', since + 1, 'user')];
  const client = { im: { v1: { message: { list: async () => ({ code: 0, data: { items } }) } } } };
  const gateway = new FeishuGateway(client as any);
  assert.equal(await gateway.findSent('private-chat', marker, since), undefined);
  items.push(item('new', since + 1));
  assert.equal(await gateway.findSent('private-chat', marker, since), 'new');
});
