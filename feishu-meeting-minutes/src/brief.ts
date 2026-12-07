import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AgentError,
  type Evidence,
  type Extraction,
  type Source,
  type Member,
  type Report,
  type PersonClaim,
} from './types.ts';
import {
  validEvidence,
  resolveReport,
  resolveMeetingDate,
  weeklyScopeConcern,
  matchPerson,
  projectCore,
  resolveDeadline,
} from './resolve.ts';
import { rowScope, projectCells, coordinatorColumn } from './table.ts';

export interface BriefClaim {
  section: 'projects' | 'other' | 'next';
  project: string;
  text: string;
  evidence: (Evidence & { source: 'meeting' | 'operator' })[];
  actionable: boolean;
  coordinator?: {
    source: 'meeting' | 'weekly' | 'operator';
    project: string;
    evidence: Evidence;
    owners: PersonClaim[];
    period: string;
    periodEvidence?: Evidence;
    unique: boolean;
  };
  concerns: string[];
}
export interface ResolvedBrief {
  section: BriefClaim['section'];
  project: string;
  text: string;
  owners: Member[];
  ownerLabel: string;
  actionable: boolean;
  concerns: string[];
  memberConcerns: string[];
}
export function sourceFingerprint(source: Source): string {
  return createHash('sha256')
    .update(
      JSON.stringify([source.ref.kind, source.ref.token, source.ref.sheetId || '', source.title, source.segments]),
    )
    .digest('hex');
}
// Operator corrections are explicitly installed local data, never model-provided authority.
// Exact source snapshots prevent applying a correction to another meeting, tab or revision.
export function loadOperatorReview(dir: string, meeting: Source, weekly: Source): Extraction['operatorReview'] {
  const path = join(dir, 'operator-review.json');
  if (!existsSync(path)) return;
  let r: any;
  try {
    r = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new AgentError('review_format', '人工校正资料无法读取，请检查 operator-review.json。');
  }
  if (r.meetingHash !== sourceFingerprint(meeting) || r.weeklyHash !== sourceFingerprint(weekly)) return;
  if (
    !Array.isArray(r.segments) ||
    r.segments.length > 100 ||
    r.segments.some((s: any) => typeof s.text !== 'string' || s.text.length > 5000 || typeof s.id !== 'string')
  )
    throw new AgentError('review_format', '人工校正资料格式无效。');
  const layout = r.layout;
  if (
    layout &&
    (!Array.isArray(layout) ||
      layout.length > 100 ||
      layout.some((x: any) => typeof x.project !== 'string' || !['projects', 'other', 'next'].includes(x.section)) ||
      new Set(layout.map((x: any) => x.project)).size !== layout.length)
  )
    throw new AgentError('review_format', '人工校正分组格式无效。');
  return {
    ref: meeting.ref,
    title: '操作人确认的本次会议校正',
    layout,
    segments: r.segments.map((s: any) => ({ id: s.id, text: s.text, heading: [], mentions: [] })),
  };
}
export function parseBriefs(value: unknown): BriefClaim[] {
  const fail = () => {
    throw new AgentError('model_format', '项目简报结构不完整，未发送通知。');
  };
  const string = (v: any, max = 2000): string =>
    typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : fail();
  const list = (v: any, max = 100): any[] => (Array.isArray(v) && v.length <= max ? v : fail());
  const evidence = (v: any): Evidence => ({ segmentId: string(v?.segmentId, 200), quote: string(v?.quote, 5000) });
  const person = (v: any): PersonClaim => ({
    name: string(v?.name, 100),
    ...(v?.id ? { id: string(v.id, 100) } : {}),
    evidence: evidence(v?.evidence),
  });
  // A model sometimes emits an empty optional next-week slot. It contains no
  // claim to validate; omit only this exact non-actionable placeholder.
  const entries = list(value).filter(
    b =>
      !(
        b?.section === 'next' &&
        b.text === '' &&
        b.actionable === false &&
        !b.coordinator &&
        Array.isArray(b.evidence) &&
        b.evidence.length === 0
      ),
  );
  const briefs = entries.map(b => {
    if (!b || !['projects', 'other', 'next'].includes(b.section) || typeof b.actionable !== 'boolean') return fail();
    const refs = list(b.evidence, 30).map(e => {
      if (!['meeting', 'operator'].includes(e?.source)) return fail();
      return { ...evidence(e), source: e.source };
    });
    if (!refs.length) return fail();
    let coordinator: BriefClaim['coordinator'];
    if (b.coordinator?.project) {
      const c = b.coordinator;
      if (!['meeting', 'weekly', 'operator'].includes(c.source)) return fail();
      coordinator = {
        source: c.source,
        project: string(c.project, 200),
        evidence: evidence(c.evidence),
        owners: list(c.owners, 20).map(person),
        period: string(c.period || 'unknown', 40),
        periodEvidence: c.periodEvidence?.quote ? evidence(c.periodEvidence) : undefined,
        unique: c.unique === true,
      };
    }
    return {
      section: b.section,
      project: string(b.project, 200),
      text: b.section === 'next' && !b.text ? '' : string(b.text),
      evidence: refs,
      actionable: b.actionable,
      coordinator,
      concerns: list(b.concerns, 20).map(s => string(s, 300)),
    };
  });
  if (!briefs.length) return fail();
  return briefs;
}
const DATE_IN_TEXT = /(?<!\d)(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号]/g;
const RELATIVE_IN_SOURCE = /(?:本周|下周|这周|周|星期)[一二三四五六日天]|今天|当天|明天|次日|后天/g;
/**
 * Every 「M月D日」 written in the brief must appear in its own quotes, or be the exact
 * conversion of a relative date in those quotes from the verified meeting date.
 * Day/month are compared as numbers so 1月1日 is not accepted from 11月1日.
 */
export function checkBriefDates(text: string, quotes: string[], meetingDate?: string): void {
  const normalize = (s: string) => s.normalize('NFKC').replace(/\s+/g, '');
  const source = normalize(quotes.join('\n'));
  const meetingYear = meetingDate ? Number(meetingDate.slice(0, 4)) : undefined;
  const quoted = [...source.matchAll(DATE_IN_TEXT)].map(m => ({
    y: m[1] && Number(m[1]),
    m: Number(m[2]),
    d: Number(m[3]),
  }));
  const relative = source.match(RELATIVE_IN_SOURCE) || [];
  for (const m of normalize(text).matchAll(DATE_IN_TEXT)) {
    const y = m[1] ? Number(m[1]) : undefined,
      month = Number(m[2]),
      day = Number(m[3]);
    const literal = quoted.some(
      q => q.m === month && q.d === day && (!y || (q.y ? q.y === y : meetingYear !== undefined && y === meetingYear)),
    );
    if (literal) continue;
    // A relative date near year end can land in January of the next year.
    const years = y ? [y] : meetingYear ? [meetingYear, meetingYear + 1] : [];
    const targets = years.map(year => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
    if (!relative.some(r => targets.includes(resolveDeadline(r, meetingDate).value)))
      throw new AgentError('evidence', '简报日期缺少依据，未发送通知。');
  }
}

interface CoordinatorResult {
  owners: Member[];
  ownerLabel: string;
  concerns: string[];
  memberConcerns: string[];
}
const MEMBER_ISSUE = /不在本群|未准确匹配本群成员|群内同名/;
const nameIn = (cell: string, name: string) => {
  const n = (x: string) => x.normalize('NFKC').replace(/\s+/g, '');
  return n(cell).includes(n(name).replace(/[(（][^()（）]*[)）]$/, ''));
};
/** Group membership checks are separate from the business-role check that precedes them. */
function matchOwners(people: PersonClaim[], source: Source, members: Member[]): CoordinatorResult {
  const results = people.map(p => matchPerson(p, source, members));
  const issues = results.flatMap(x => (x.concern ? [x.concern] : []));
  return {
    owners: issues.length
      ? []
      : [...new Map(results.flatMap(x => (x.member ? [x.member] : [])).map(m => [m.id, m])).values()],
    ownerLabel: people.map(p => p.name).join('、'),
    concerns: issues.filter(x => !MEMBER_ISSUE.test(x)),
    memberConcerns: issues.filter(x => MEMBER_ISSUE.test(x)),
  };
}
const unresolved = (concern: string): CoordinatorResult => ({
  owners: [],
  ownerLabel: '',
  concerns: [concern],
  memberConcerns: [],
});

/**
 * Weekly-table coordinator. Independent of the brief's body evidence, so a paragraph backed
 * only by the operator correction can still take its coordinator from the bound weekly sheet.
 */
function weeklyCoordinator(
  project: string,
  c: NonNullable<BriefClaim['coordinator']>,
  weekly: Source,
  meetingDate: string | undefined,
  members: Member[],
): CoordinatorResult {
  const row = weekly.segments.find(s => s.id === c.evidence.segmentId)!;
  const core = projectCore(project);
  const cells = rowScope(weekly, row);
  const names = cells ? projectCells(cells) : [];
  if (names.length) {
    // With a recognised header, only the project/module column names the row; a word
    // elsewhere in the row (内容 in a progress cell, for example) does not.
    const matches = names.some(cell => {
      const x = projectCore(cell);
      return x.includes(core) || (x.length >= 2 && core.includes(x));
    });
    if (!matches) return unresolved('周会项目列与本段项目不一致，统筹待确认');
  }
  const scope = weeklyScopeConcern(c, project, weekly, meetingDate);
  if (scope) return unresolved(scope);
  if (!c.owners.length) return unresolved('统筹负责人待确认');
  if (cells) {
    // 策划 / 内容 / 媒介 columns are executors of a module, not the project coordinator.
    for (const p of c.owners) {
      const held = cells.filter(x => x.header && nameIn(x.value, p.name));
      if (held.length && !held.some(x => coordinatorColumn(x.header!, core)))
        return unresolved(`周会中${p.name}所在列为「${held.map(x => x.header).join('、')}」，不是本项目统筹列，待确认`);
    }
  }
  return matchOwners(c.owners, weekly, members);
}

/** Meeting or operator text: only an explicit 统筹 / 负责人 statement can name a coordinator. */
function statedCoordinator(c: NonNullable<BriefClaim['coordinator']>, source: Source, members: Member[]) {
  if (!/统筹|总负责|项目负责人|模块负责人|下一周总结|下周总结/.test(c.evidence.quote))
    return unresolved('统筹身份未明确，需确认');
  if (!c.owners.length) return unresolved('统筹负责人待确认');
  if (!c.owners.every(p => validEvidence(source, p.evidence) && p.evidence.quote.includes(p.name)))
    return unresolved('统筹负责人姓名依据无法核验');
  return matchOwners(c.owners, source, members);
}

function resolveCoordinator(
  b: BriefClaim,
  raw: Extraction,
  meeting: Source,
  weekly: Source,
  meetingDate: string | undefined,
  members: Member[],
): CoordinatorResult | undefined {
  const c = b.coordinator;
  if (!c) return;
  const source = c.source === 'operator' ? raw.operatorReview : c.source === 'weekly' ? weekly : meeting;
  const row = source?.segments.find(s => s.id === c.evidence.segmentId);
  const core = projectCore(b.project);
  const projectMatches =
    core.length > 0 && !!row && (projectCore(c.project).includes(core) || projectCore(row.text).includes(core));
  const sameScope = c.owners.every(p => p.evidence.segmentId === c.evidence.segmentId);
  if (
    !source ||
    !validEvidence(source, c.evidence) ||
    !c.evidence.quote.includes(c.project) ||
    !projectMatches ||
    !sameScope ||
    !c.unique
  )
    return unresolved('统筹负责人依据或对应范围待确认');
  return c.source === 'weekly'
    ? weeklyCoordinator(b.project, c, weekly, meetingDate, members)
    : statedCoordinator(c, source, members);
}

const SECTION_ORDER: Record<BriefClaim['section'], number> = { projects: 0, other: 1, next: 2 };
const projectKey = (b: BriefClaim) => `${b.section}:${b.project.normalize('NFKC').replace(/\s+/g, '')}`;
const ownerNames = (b: BriefClaim) => JSON.stringify((b.coordinator?.owners || []).map(p => p.name).sort());
/**
 * The model is asked for one paragraph per project, but if it splits one project into
 * several (e.g. once under 产品 and once under its own name), merge them instead of
 * scattering the information. Conflicting coordinators are not guessed.
 */
export function mergeBriefs(briefs: BriefClaim[]): BriefClaim[] {
  const merged = new Map<string, BriefClaim>();
  const conflicted = new Set<string>();
  for (const b of briefs) {
    const key = projectKey(b);
    const prev = merged.get(key);
    if (!prev) {
      merged.set(key, { ...b, evidence: [...b.evidence], concerns: [...b.concerns] });
      continue;
    }
    const trim = (t: string) => t.replace(/[；。;，,\s]+$/, '');
    prev.text = [prev.text, b.text].map(trim).filter(Boolean).join('；');
    prev.evidence.push(...b.evidence);
    prev.concerns.push(...b.concerns);
    prev.actionable ||= b.actionable;
    if (conflicted.has(key)) continue;
    if (!prev.coordinator) prev.coordinator = b.coordinator;
    else if (b.coordinator && ownerNames(prev) !== ownerNames(b)) {
      prev.coordinator = undefined;
      conflicted.add(key);
      prev.concerns.push('同一项目给出了不同统筹，待确认');
    }
  }
  // Stable: keeps meeting order inside each section, but never numbers a project under 其他事项.
  return [...merged.values()].sort((a, b) => SECTION_ORDER[a.section] - SECTION_ORDER[b.section]);
}

export function resolveBriefReport(raw: Extraction, meeting: Source, weekly: Source, members: Member[]): Report {
  // No received-time fallback: only a quoted meeting date anchors relative dates.
  const meetingDate = resolveMeetingDate(raw, meeting);
  const base = resolveReport({ ...raw, conclusions: [], actions: [] }, meeting, weekly, members);
  const layout = raw.operatorReview?.layout;
  if (
    layout &&
    (layout.length !== raw.briefs!.length ||
      layout.some(x => raw.briefs!.filter(b => b.project === x.project).length !== 1))
  )
    throw new AgentError('evidence', '简报遗漏或重复了操作人确认的项目，请重新整理。');
  const claims = layout
    ? layout.map(x => ({ ...raw.briefs!.find(b => b.project === x.project)!, section: x.section }))
    : mergeBriefs(raw.briefs!);
  const briefs: ResolvedBrief[] = claims.map(b => {
    for (const e of b.evidence) {
      const source = e.source === 'operator' ? raw.operatorReview : meeting;
      if (!source || !validEvidence(source, e))
        throw new AgentError('evidence', '项目简报缺少有效原文依据，未发送通知。');
    }
    checkBriefDates(
      b.text,
      b.evidence.map(e => e.quote),
      meetingDate,
    );
    const coordinator = resolveCoordinator(b, raw, meeting, weekly, meetingDate, members);
    const concerns = [...b.concerns, ...(coordinator?.concerns || [])];
    if (!meetingDate && /本周|下周|今日|今天|明天|周[一二三四五六日]/.test(b.text))
      concerns.push('缺少会议日期，相对时间待确认');
    return {
      section: b.section,
      project: b.project,
      text: b.text,
      owners: coordinator?.owners || [],
      ownerLabel: coordinator?.ownerLabel || '',
      actionable: b.actionable,
      concerns: [...new Set(concerns)],
      memberConcerns: [...new Set(coordinator?.memberConcerns || [])],
    };
  });
  return { ...base, briefs };
}
