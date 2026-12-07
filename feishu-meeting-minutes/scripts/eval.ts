// Offline extraction evaluation. Never reads or writes data/state.json, never sends Feishu messages,
// and never applies data/operator-review.json: the point is to see automatic extraction on its own.
//
//   npm run eval -- --snapshot snap.json [--response reply.json] [--expected corrected.txt] [--out dir]
//
// snap.json      {"meeting": Source, "weekly": Source, "members": [{"id","name"}]}  (members optional)
// --response     replay a stored model reply ({"content": "..."} as in last-model-response.json); no model call
// --expected     the operator's corrected summary (.txt), or operator-review.json (its segments are used)
// Without --response the configured model is called once (needs DEEPSEEK_API_KEY / MODEL_ENV_FILE).
// Output files contain meeting content: they are written 0600 under eval-output/ (git-ignored).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config.ts';
import { extract, parseModelContent } from '../src/extract.ts';
import { resolveBriefReport } from '../src/brief.ts';
import { plainReportParts } from '../src/cards.ts';
import {
  compareWithExpected,
  parseExpected,
  parseExpectedReview,
  uncitedSegments,
  withColumns,
} from '../src/evaluate.ts';
import { AgentError, type Extraction, type Member, type Report, type Source } from '../src/types.ts';

const { values: args } = parseArgs({
  options: {
    snapshot: { type: 'string' },
    response: { type: 'string' },
    expected: { type: 'string' },
    out: { type: 'string' },
  },
});
const readJson = (file: string) => JSON.parse(readFileSync(resolve(file), 'utf8'));
const isSource = (x: any): x is Source => !!x?.ref?.kind && Array.isArray(x?.segments);

async function main() {
  if (!args.snapshot)
    throw new Error('用法：npm run eval -- --snapshot 快照.json [--response 模型返回.json] [--expected 人工版.txt]');
  const snap = readJson(args.snapshot);
  const meeting: Source = snap.meeting,
    weekly: Source = snap.weekly && withColumns(snap.weekly),
    members: Member[] = Array.isArray(snap.members) ? snap.members : [];
  if (!isSource(meeting) || !isSource(weekly)) throw new Error('快照需要 meeting 与 weekly 两份 Source');

  const out = resolve(args.out || join('eval-output', new Date().toISOString().replace(/[:.]/g, '-')));
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const write = (name: string, body: string) => writeFileSync(join(out, name), body, { mode: 0o600 });

  let raw: Extraction;
  if (args.response) {
    const stored = readJson(args.response);
    raw = parseModelContent(typeof stored?.content === 'string' ? stored.content : JSON.stringify(stored));
  } else {
    const c = loadConfig();
    if (!c.apiKey) throw new Error('未配置模型密钥；或改用 --response 重放已存的模型返回');
    raw = await extract(c, meeting, weekly, members, {
      useOperatorReview: false,
      diagnosticsFile: join(out, 'model-response.json'),
    });
  }

  let report: Report | undefined, rejected: string | undefined;
  try {
    report = resolveBriefReport(raw, meeting, weekly, members);
    write(
      'report.txt',
      plainReportParts(report, false, false)
        .map(p => p.card.text)
        .join('\n\n'),
    );
  } catch (e) {
    rejected = e instanceof AgentError ? e.message : '校验阶段异常';
  }
  const uncited = uncitedSegments(raw, meeting);
  write('uncited.txt', uncited.map(s => `${s.id}\t${s.text}`).join('\n'));
  write(
    'briefs.json',
    JSON.stringify(
      (report?.briefs || []).map(b => ({
        section: b.section,
        project: b.project,
        coordinator: b.ownerLabel,
        concerns: b.concerns,
        memberConcerns: b.memberConcerns,
      })),
      null,
      2,
    ),
  );

  const counted = meeting.segments.filter(s => s.id !== 'source:title').length;
  const summary: Record<string, unknown> = {
    output: out,
    sentWouldBe: rejected ? `拒发：${rejected}` : '可发送',
    paragraphs: report?.briefs?.length ?? raw.briefs?.length ?? 0,
    withCoordinator: report?.briefs?.filter(b => b.ownerLabel).length ?? 0,
    withConcerns: report?.briefs?.filter(b => b.concerns.length).length ?? 0,
    meetingSegments: counted,
    uncitedSegments: uncited.length,
  };
  if (args.expected && report) {
    const file = resolve(args.expected);
    const expected = file.endsWith('.json')
      ? parseExpectedReview(readJson(file))
      : parseExpected(readFileSync(file, 'utf8'));
    if (!expected.length) throw new Error('人工对照文件没有可识别的项目，不能计算对照结果');
    const cmp = compareWithExpected(report, expected);
    write('compare.json', JSON.stringify(cmp, null, 2));
    summary.expectedParagraphs = cmp.matched.length + cmp.missing.length;
    summary.matched = cmp.matched.length;
    summary.wrongSection = cmp.matched.filter(m => !m.sectionOk).map(m => m.project);
    summary.coordinatorMismatch = cmp.matched
      .filter(m => !m.coordinatorOk)
      .map(
        m =>
          `${m.project}: 期望 ${m.expected.coordinators.join('、') || '（无）'} / 实际 ${m.got.join('、') || '（无）'}`,
      );
    summary.missing = cmp.missing.map(m => m.project);
    summary.extra = cmp.extra.map(m => m.project);
  }
  console.log(JSON.stringify(summary, null, 2));
}
main().catch(e => {
  console.error(e instanceof Error ? e.message : '评估失败');
  process.exitCode = 1;
});
