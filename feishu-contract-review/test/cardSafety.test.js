import test from 'node:test';
import assert from 'node:assert/strict';

process.env.FEISHU_APP_ID ||= 'test';
process.env.FEISHU_APP_SECRET ||= 'test';
process.env.LLM_API_KEY ||= 'test';
const { buildSummaryCard, neutralizeLarkMd } = await import('../src/feishu/messages.js');

test('model output cannot @all or inject links into the summary card', () => {
  const items = [
    '甲方应支付 10万元。依据：第三条 <at id=all></at>',
    '详情见 [官方说明](https://phish.example)。依据：附件',
    '合作期限 1 年。依据：第二条',
    '违约金 20%。依据：第九条'
  ];
  const card = buildSummaryCard({ title: '合作协议<at id=all></at>.pdf', items, notifyOpenIds: ['ou_legit'] });
  assert.equal(card.includes('id=all'), false);
  assert.equal(card.includes('](https://phish.example)'), false);
  assert.ok(card.includes('<at id=ou_legit></at>'), 'configured reviewers are still mentioned');
});

test('neutralizeLarkMd keeps ordinary contract text readable', () => {
  assert.equal(neutralizeLarkMd('金额 > 5万 且 < 10万'), '金额 ＞ 5万 且 ＜ 10万');
});
