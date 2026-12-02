import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseExtraction } from '../src/extract.ts';
import { resolveBriefReport, sourceFingerprint, loadOperatorReview, checkBriefDates } from '../src/brief.ts';
import { plainReportParts } from '../src/cards.ts';
import type { Source, Extraction } from '../src/types.ts';
const source = (token: string, text: string): Source => ({
  ref: { kind: 'docx', token, url: `https://x.feishu.cn/docx/${token}` },
  title: token,
  segments: [{ id: token, text, heading: [], mentions: [] }],
});
function fixture() {
  const meeting = source('m', '2026年11月5日会议。偶像：拍摄完成，费用由小陈推进。');
  const weekly = source('w', '偶像 | 项目负责人：小方');
  const operator = source('o', '偶像：拍摄完成，费用由小陈推进。统筹负责人：小方（Fang）');
  const raw = parseExtraction({
    meetingDate: { value: '2026-11-05', evidence: { segmentId: 'm', quote: '2026年11月5日' } },
    briefs: [
      {
        section: 'projects',
        project: '偶像',
        text: '拍摄完成，费用由小陈推进。',
        evidence: [{ source: 'meeting', segmentId: 'm', quote: '偶像：拍摄完成，费用由小陈推进。' }],
        actionable: true,
        coordinator: {
          source: 'weekly',
          project: '偶像',
          evidence: { segmentId: 'w', quote: weekly.segments[0].text },
          period: 'undated',
          unique: true,
          owners: [{ name: '小方', evidence: { segmentId: 'w', quote: '项目负责人：小方' } }],
        },
        concerns: [],
      },
    ],
  });
  return {
    meeting,
    weekly,
    operator,
    raw,
    members: [
      { id: 'ou_fang', name: '小方' },
      { id: 'ou_chen', name: '小陈' },
    ],
  };
}
const render = (f = fixture(), mention = false) => {
  const r = resolveBriefReport(f.raw, f.meeting, f.weekly, f.members);
  return {
    r,
    text: plainReportParts(r, true, mention)
      .map(p => p.card.text)
      .join('\n'),
  };
};
test('统筹与执行人独立：费用执行人留正文，段尾为项目负责人', () => {
  const { r, text } = render();
  assert.deepEqual(
    r.briefs![0].owners.map(m => m.name),
    ['小方'],
  );
  assert.match(text, /费用由小陈推进。 小方/);
  assert.doesNotMatch(text, /<at /);
});
test('只有确认的统筹会被提及，正文执行人不误@', () => {
  const { text } = render(fixture(), true);
  assert.match(text, /<at user_id="ou_fang">/);
  assert.doesNotMatch(text, /<at user_id="ou_chen">/);
});
test('有效日期/周次校验沿用，过期周会不能提供统筹', () => {
  const f = fixture();
  f.weekly.segments[0].text += ' 2026-10-12';
  const c = f.raw.briefs![0].coordinator!;
  c.period = '2026-10-12';
  c.periodEvidence = { segmentId: 'w', quote: '2026-10-12' };
  const { r } = render(f);
  assert.equal(r.briefs![0].owners.length, 0);
  assert.match(r.briefs![0].concerns.join(''), /周期/);
});
test('操作人确认可修订统筹，昵称括号仅在唯一姓名匹配时处理', () => {
  const f = fixture();
  f.raw.operatorReview = f.operator;
  f.raw.briefs![0].coordinator = {
    source: 'operator',
    project: '偶像',
    evidence: { segmentId: 'o', quote: f.operator.segments[0].text },
    owners: [{ name: '小方（Fang）', evidence: { segmentId: 'o', quote: '统筹负责人：小方（Fang）' } }],
    unique: true,
    period: 'undated',
  };
  assert.equal(render(f).r.briefs![0].owners[0].id, 'ou_fang');
  f.members.push({ id: 'ou_other', name: '小方（另一个）' });
  assert.equal(render(f).r.briefs![0].owners.length, 0);
});
test('错误项目的负责人证据不能跨行套用', () => {
  const f = fixture();
  f.raw.briefs![0].project = '草莓';
  const { r } = render(f);
  assert.equal(r.briefs![0].owners.length, 0);
  assert.match(r.briefs![0].concerns.join(''), /范围/);
});
test('任务指派不能伪装成会议统筹', () => {
  const f = fixture();
  f.raw.briefs![0].coordinator = {
    source: 'meeting',
    project: '偶像',
    evidence: { segmentId: 'm', quote: '偶像：拍摄完成，费用由小陈推进。' },
    owners: [{ name: '小陈', evidence: { segmentId: 'm', quote: '费用由小陈推进' } }],
    unique: true,
    period: 'undated',
  };
  const { r } = render(f);
  assert.equal(r.briefs![0].owners.length, 0);
  assert.match(r.briefs![0].concerns.join(''), /统筹身份/);
});
test('伪造校正来源或正文依据拒绝整份结果', () => {
  const f = fixture();
  f.raw.briefs![0].evidence = [{ source: 'operator', segmentId: 'o', quote: '任意内容' }];
  assert.throws(() => render(f), /依据/);
  f.raw.operatorReview = f.operator;
  assert.throws(() => render(f), /依据/);
});
test('私聊保留群外统筹姓名，群发模式列待确认而不@', () => {
  const f = fixture();
  f.members = [];
  assert.match(render(f).text, /小方/);
  assert.doesNotMatch(render(f).text, /未准确匹配/);
  assert.match(render(f, true).text, /待确认/);
  assert.doesNotMatch(render(f, true).text, /<at /);
});
test('只有状态无待办时不@统筹', () => {
  const f = fixture();
  f.raw.briefs![0].actionable = false;
  assert.doesNotMatch(render(f, true).text, /<at /);
});
test('用户校正与会议、周会精确快照绑定，修改或换来源均不沿用', () => {
  const f = fixture(),
    dir = mkdtempSync(join(tmpdir(), 'review-'));
  try {
    writeFileSync(
      join(dir, 'operator-review.json'),
      JSON.stringify({
        meetingHash: sourceFingerprint(f.meeting),
        weeklyHash: sourceFingerprint(f.weekly),
        segments: f.operator.segments,
      }),
    );
    assert.ok(loadOperatorReview(dir, f.meeting, f.weekly));
    const changed = structuredClone(f.meeting);
    changed.segments[0].text += '更新';
    assert.equal(loadOperatorReview(dir, changed, f.weekly), undefined);
    const other = structuredClone(f.weekly);
    other.ref.token = 'other';
    assert.equal(loadOperatorReview(dir, f.meeting, other), undefined);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
test('模型无法注入操作人校正权限', () => {
  const f = fixture();
  const parsed = parseExtraction({ ...f.raw, operatorReview: f.operator });
  assert.equal(parsed.operatorReview, undefined);
});
test('分组保留内容模块、跨项目事项及下周总结', () => {
  const f = fixture();
  const b = f.raw.briefs![0];
  f.raw.briefs = [
    { ...b, project: '内容', coordinator: undefined },
    { ...b, project: '项目提报', section: 'other', coordinator: undefined },
    { ...b, project: '下一周总结', section: 'next', text: '小方', coordinator: undefined },
  ];
  const { text } = render(f);
  assert.match(text, /1. 内容/);
  assert.match(text, /其他事项\n（1）项目提报/);
  assert.match(text, /下一周总结：小方/);
});
test('没有会议日期时相对时间保持原文并注明待确认', () => {
  const f = fixture();
  f.raw.meetingDate = undefined;
  f.raw.briefs![0].text = '下周推进费用';
  const { text } = render(f);
  assert.match(text, /下周推进费用/);
  assert.match(text, /缺少会议日期/);
});

test('正文绝对日期必须有原文或明确相对日期依据', () => {
  assert.doesNotThrow(() => checkBriefDates('11月11日前', ['下周三前'], '2026-11-05'));
  assert.throws(() => checkBriefDates('11月12日前', ['下周三前'], '2026-11-05'), /日期缺少依据/);
  assert.throws(() => checkBriefDates('11月11日前', ['下周三前']), /日期缺少依据/);
});

test('操作人确认的版式覆盖模型分组错误，缺项或重复则拒绝发送', () => {
  const f = fixture();
  f.raw.operatorReview = { ...f.operator, layout: [{ project: '偶像', section: 'projects' }] };
  f.raw.briefs![0].section = 'other';
  assert.equal(render(f).r.briefs![0].section, 'projects');
  f.raw.operatorReview.layout!.push({ project: '内容', section: 'projects' });
  assert.throws(() => render(f), /遗漏或重复/);
});
test('下周总结只有姓名时允许空正文', () => {
  const f = fixture();
  const b = { ...f.raw.briefs![0], section: 'next', project: '下一周总结', text: '' };
  assert.doesNotThrow(() => parseExtraction({ briefs: [b] }));
});
