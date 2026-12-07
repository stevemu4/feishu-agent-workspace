// Regression tests for the 2026-11 review: coordinator verification, grouping, dates, weekly headers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseExtraction, parseModelContent } from '../src/extract.ts';
import {
  resolveBriefReport,
  checkBriefDates,
  sourceFingerprint,
  loadOperatorReview,
  mergeBriefs,
} from '../src/brief.ts';
import { plainReportParts } from '../src/cards.ts';
import { sheetsSource } from '../src/documents.ts';
import { rowCells, coordinatorColumn, weeklyReference } from '../src/table.ts';
import type { Source, Member } from '../src/types.ts';

const doc = (token: string, ...texts: string[]): Source => ({
  ref: { kind: 'docx', token, url: `https://x.feishu.cn/docx/${token}` },
  title: token,
  segments: texts.map((text, i) => ({ id: `${token}${i || ''}`, text, heading: [], mentions: [] })),
});
const meeting = doc('m', '2026年11月5日周会。偶像：拍摄完成，费用由小陈推进。内容：视频本周完成。');
const date = { value: '2026-11-05', evidence: { segmentId: 'm', quote: '2026年11月5日' } };
const members: Member[] = [
  { id: 'ou_fang', name: '小方' },
  { id: 'ou_chen', name: '小陈' },
  { id: 'ou_wang', name: '小王' },
];
const brief = (o: any = {}) => ({
  section: 'projects',
  project: '偶像',
  text: '拍摄完成，费用由小陈推进。',
  evidence: [{ source: 'meeting', segmentId: 'm', quote: '偶像：拍摄完成，费用由小陈推进。' }],
  actionable: true,
  concerns: [],
  ...o,
});
const resolve = (briefs: any[], weekly: Source, extra: any = {}) => {
  const raw = parseExtraction({ meetingDate: date, briefs });
  Object.assign(raw, extra);
  return resolveBriefReport(raw, meeting, weekly, members);
};
const text = (r: ReturnType<typeof resolve>) => plainReportParts(r, false, false)[0].card.text as string;

// Weekly sheet with a header row: 项目 | 统筹 | 策划 | 进度
const sheet = sheetsSource(
  { kind: 'sheets', token: 'w', sheetId: 's', url: 'https://x.feishu.cn/sheets/w?sheet=s' },
  '10.26-11.5（测试）',
  [
    ['项目', '统筹', '策划', '进度'],
    ['偶像', '小方', '小陈', '内容已拍摄'],
    ['内容', '小王', '', ''],
    ['泰绿', '小方', '', ''],
  ],
);
const weeklyCoordinator = (row: number, project: string, name: string, quote: string) => ({
  source: 'weekly',
  project,
  evidence: { segmentId: `s!row:${row}`, quote: sheet.segments.find(s => s.id === `s!row:${row}`)!.text },
  period: 'selected_sheet',
  unique: true,
  owners: [{ name, evidence: { segmentId: `s!row:${row}`, quote } }],
});

test('正文只有人工校正依据时，周会统筹仍可独立核验，不再整份拒发', () => {
  const operator = doc('o', '泰绿：样品已确认。');
  const r = resolve(
    [
      brief(),
      brief({
        project: '泰绿',
        text: '样品已确认。',
        evidence: [{ source: 'operator', segmentId: 'o', quote: '泰绿：样品已确认。' }],
        coordinator: weeklyCoordinator(4, '泰绿', '小方', 'B4=小方'),
      }),
    ],
    sheet,
    { operatorReview: operator },
  );
  assert.deepEqual(
    r.briefs![1].owners.map(m => m.id),
    ['ou_fang'],
  );
  assert.deepEqual(r.briefs![1].concerns, []);
});

test('统筹列的人可做项目统筹', () => {
  const r = resolve([brief({ coordinator: weeklyCoordinator(2, '偶像', '小方', 'B2=小方') })], sheet);
  assert.equal(r.briefs![0].ownerLabel, '小方');
  assert.match(text(r), /费用由小陈推进。 小方/);
});

test('策划列的执行人不能被选成项目统筹', () => {
  const r = resolve([brief({ coordinator: weeklyCoordinator(2, '偶像', '小陈', 'C2=小陈') })], sheet);
  assert.equal(r.briefs![0].ownerLabel, '');
  assert.match(r.briefs![0].concerns.join(''), /小陈所在列为「策划」/);
});

test('有表头时只看项目列：别的单元格出现“内容”不能把偶像行当成内容模块', () => {
  const c = weeklyCoordinator(2, '内容', '小方', 'B2=小方');
  c.evidence.quote = 'D2=内容已拍摄';
  c.owners[0].evidence.quote = 'B2=小方';
  const r = resolve(
    [
      brief({
        project: '内容',
        text: '视频本周完成。',
        evidence: [{ source: 'meeting', segmentId: 'm', quote: '内容：视频本周完成。' }],
        coordinator: c,
      }),
    ],
    sheet,
  );
  assert.equal(r.briefs![0].owners.length, 0);
  assert.match(r.briefs![0].concerns.join(''), /项目列/);
});

test('模块负责人列只对对应模块有效', () => {
  assert.equal(coordinatorColumn('统筹', '偶像'), true);
  assert.equal(coordinatorColumn('项目负责人', '偶像'), true);
  assert.equal(coordinatorColumn('内容负责人', '偶像'), false);
  assert.equal(coordinatorColumn('内容负责人', '内容'), true);
  assert.equal(coordinatorColumn('策划', '偶像'), false);
  assert.equal(coordinatorColumn('媒介', '媒介'), true);
});

test('无表头的周会保持原有规则，不额外拒绝', () => {
  const plain = doc('w', '偶像 | 项目负责人：小方');
  const r = resolve(
    [
      brief({
        coordinator: {
          source: 'weekly',
          project: '偶像',
          evidence: { segmentId: 'w', quote: '偶像 | 项目负责人：小方' },
          period: 'undated',
          unique: true,
          owners: [{ name: '小方', evidence: { segmentId: 'w', quote: '项目负责人：小方' } }],
        },
      }),
    ],
    plain,
  );
  assert.equal(r.briefs![0].ownerLabel, '小方');
});

test('周会表头放在 segments 之外，人工校正指纹不受影响', () => {
  assert.deepEqual(sheet.columns, { A: '项目', B: '统筹', C: '策划', D: '进度' });
  assert.equal(sheet.headerRow, 1);
  const { columns, headerRow, ...bare } = sheet;
  assert.equal(sourceFingerprint(sheet), sourceFingerprint(bare as Source));
  assert.equal(sheet.segments[1].text, 'A2=偶像 | B2=小方 | C2=小陈 | D2=内容已拍摄');
});

test('表格行解析兼容表格页签与文档表格', () => {
  assert.deepEqual(rowCells('A2=偶像 | B2=（空）'), [
    { column: 'A', value: '偶像' },
    { column: 'B', value: '' },
  ]);
  assert.deepEqual(rowCells('列1=项目 | 列2=负责人'), [
    { column: '列1', value: '项目' },
    { column: '列2', value: '负责人' },
  ]);
});

test('分组乱序时稳定重排：项目编号连续，其他事项与下周总结在后', () => {
  const r = resolve(
    [
      brief(),
      brief({ section: 'next', project: '下一周总结', text: '小王' }),
      brief({ section: 'other', project: '提报' }),
      brief({ project: '内容' }),
    ],
    sheet,
  );
  const t = text(r);
  assert.match(t, /1\. 偶像：[^\n]*\n2\. 内容：[^\n]*\n\n其他事项\n（1）提报：[^\n]*\n\n下一周总结：小王/);
});

test('同一项目被拆成多段时合并，不分散信息', () => {
  const merged = mergeBriefs(
    parseExtraction({ briefs: [brief(), brief({ text: '下周提交方案。', actionable: false })] }).briefs!,
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].text, '拍摄完成，费用由小陈推进；下周提交方案');
  assert.equal(merged[0].evidence.length, 2);
  assert.equal(merged[0].actionable, true);
});

test('合并时两段统筹不同则不猜，标待确认', () => {
  const a = weeklyCoordinator(2, '偶像', '小方', 'B2=小方');
  const b = weeklyCoordinator(2, '偶像', '小陈', 'C2=小陈');
  const r = resolve([brief({ coordinator: a }), brief({ text: '下周提交方案。', coordinator: b })], sheet);
  assert.equal(r.briefs!.length, 1);
  assert.equal(r.briefs![0].ownerLabel, '');
  assert.match(r.briefs![0].concerns.join(''), /不同统筹/);
});

test('日期按数字比对：1月1日不能借用11月1日', () => {
  assert.throws(() => checkBriefDates('1月1日完成', ['11月1日完成'], '2026-11-05'), /日期缺少依据/);
  assert.doesNotThrow(() => checkBriefDates('11月1日完成', ['11月1日完成'], '2026-11-05'));
  assert.doesNotThrow(() => checkBriefDates('11月12号前', ['11月12日前'], '2026-11-05'));
  assert.doesNotThrow(() => checkBriefDates('2026年11月12日前', ['11月12日前'], '2026-11-05'));
  assert.throws(() => checkBriefDates('2025年11月12日前', ['11月12日前'], '2026-11-05'), /日期缺少依据/);
});

test('年末的相对日期可落到次年一月', () => {
  assert.doesNotThrow(() => checkBriefDates('1月6日前', ['下周三前'], '2026-12-31'));
  assert.throws(() => checkBriefDates('1月7日前', ['下周三前'], '2026-12-31'), /日期缺少依据/);
});

test('存档的模型返回可离线重放，且不能自带人工校正权限', () => {
  const content = JSON.stringify({ briefs: [brief()], operatorReview: doc('o', '伪造') });
  assert.equal(parseModelContent(content).operatorReview, undefined);
  assert.throws(() => parseModelContent('not json'), /有效 JSON/);
});

test('人工校正文件损坏时给出明确提示', () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-'));
  try {
    writeFileSync(join(dir, 'operator-review.json'), '{broken');
    assert.throws(() => loadOperatorReview(dir, meeting, sheet), /人工校正资料无法读取/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

import {
  parseExpected,
  parseExpectedReview,
  compareWithExpected,
  uncitedSegments,
  withColumns,
} from '../src/evaluate.ts';
test('评估：解析人工版三类段落与段尾统筹', () => {
  const e = parseExpected(
    '【周会】1105核心会议纪要（更新版）\n1. 偶像：拍摄完成。 方宇薇\n2. 内容：视频本周完成。\n\n其他事项\n（1）项目提报：周五前提交。 小方、小王\n\n下一周总结：小陈',
  );
  assert.deepEqual(e, [
    { section: 'projects', project: '偶像', coordinators: ['方宇薇'] },
    { section: 'projects', project: '内容', coordinators: [] },
    { section: 'other', project: '项目提报', coordinators: ['小方', '小王'] },
    { section: 'next', project: '下一周总结', coordinators: ['小陈'] },
  ]);
});
test('评估：对照报出缺失、多余、分组错误和统筹不符', () => {
  const r = resolve(
    [
      brief({ coordinator: weeklyCoordinator(2, '偶像', '小方', 'B2=小方') }),
      brief({ section: 'other', project: '内容' }),
      brief({ project: '花絮' }),
    ],
    sheet,
  );
  const cmp = compareWithExpected(r, parseExpected('1. 偶像项目：x。 小王\n2. 内容：x。\n3. PR：x。'));
  assert.deepEqual(
    cmp.missing.map(x => x.project),
    ['PR'],
  );
  assert.deepEqual(
    cmp.extra.map(x => x.project),
    ['花絮'],
  );
  assert.equal(cmp.matched.find(x => x.project === '内容')!.sectionOk, false);
  assert.equal(cmp.matched.find(x => x.project === '偶像项目')!.coordinatorOk, false);
});
test('评估：未引用原文段与旧快照表头恢复', () => {
  const raw = parseExtraction({ meetingDate: date, briefs: [brief()] });
  const m = doc('m', '2026年11月5日周会。', '偶像：拍摄完成，费用由小陈推进。', 'PR：官网物料本周更新。');
  raw.briefs![0].evidence[0].segmentId = 'm1';
  raw.meetingDate!.evidence.segmentId = 'm';
  assert.deepEqual(
    uncitedSegments(raw, m).map(s => s.id),
    ['m2'],
  );
  const { columns, headerRow, ...old } = sheet;
  assert.deepEqual(withColumns(old as Source).columns, sheet.columns);
});

test('三段及以上统筹冲突不能被后续段落重新覆盖', () => {
  const a = weeklyCoordinator(2, '偶像', '小方', 'B2=小方');
  const b = weeklyCoordinator(2, '偶像', '小陈', 'C2=小陈');
  const r = resolve([brief({ coordinator: a }), brief({ coordinator: b }), brief({ coordinator: a })], sheet);
  assert.equal(r.briefs![0].ownerLabel, '');
  assert.equal(r.briefs![0].owners.length, 0);
  assert.match(r.briefs![0].concerns.join(''), /不同统筹/);
});

test('风险说明长表头不妨碍识别项目与负责人列', () => {
  const s = sheetsSource(sheet.ref, sheet.title, [
    ['项目', '负责人', '项目风险点（待协调及决策问题，请补充说明）'],
    ['偶像', '小方', '样品正常'],
  ]);
  assert.equal(s.columns?.A, '项目');
  assert.equal(s.columns?.B, '负责人');
  assert.equal(s.headerRow, 1);
});

test('原文只有月日且会议日期缺失时不得补造年份', () => {
  assert.throws(() => checkBriefDates('2028年11月12日完成', ['11月12日完成']), /日期缺少依据/);
  assert.doesNotThrow(() => checkBriefDates('11月12日完成', ['11月12日完成']));
});

test('提供给模型的周会参考不含历史进度计划，保持原文和校正指纹不变', () => {
  const s = sheetsSource(sheet.ref, sheet.title, [
    ['项目', '负责人', '项目概述', '本周工作进度', '下周工作计划', '项目风险点（待协调及决策问题）'],
    ['小鸟', '小方', '愤怒的小鸟联名', '历史待办甲', '历史待办乙', '历史问题丙'],
  ]);
  const hash = sourceFingerprint(s),
    projected = weeklyReference(s);
  assert.equal(sourceFingerprint(s), hash);
  assert.match(s.segments[1].text, /历史待办甲/);
  assert.doesNotMatch(projected.segments[1].text, /历史待办|历史问题/);
  assert.match(projected.segments[1].text, /A2=小鸟 \| B2=小方 \| C2=愤怒的小鸟联名/);
  assert.notEqual(projected.segments[1], s.segments[1]);
});

test('评估可读取实际人工校正JSON布局和统筹，避免零项目假成功', () => {
  assert.deepEqual(
    parseExpectedReview({
      layout: [
        { project: '偶像', section: 'projects' },
        { project: '下一周总结', section: 'next' },
      ],
      segments: [
        { text: '项目与模块｜偶像；统筹负责人：小方。正文：已拍摄。' },
        { text: '下周安排｜下一周总结；统筹负责人：小陈。正文：' },
      ],
    }),
    [
      { section: 'projects', project: '偶像', coordinators: ['小方'] },
      { section: 'next', project: '下一周总结', coordinators: ['小陈'] },
    ],
  );
  assert.deepEqual(parseExpectedReview({ segments: [] }), []);
});

test('省略无事实的下周总结占位，但缺证据的实际主张仍拒绝', () => {
  const raw = parseExtraction({
    briefs: [
      brief(),
      { section: 'next', project: '下一周总结', text: '', actionable: false, evidence: [], concerns: [] },
    ],
  });
  assert.equal(raw.briefs!.length, 1);
  assert.throws(
    () =>
      parseExtraction({
        briefs: [
          brief(),
          { section: 'next', project: '下一周总结', text: '小王', actionable: false, evidence: [], concerns: [] },
        ],
      }),
    /结构不完整/,
  );
});
