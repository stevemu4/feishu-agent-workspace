import {
  AgentError,
  type Evidence,
  type Source,
  type Extraction,
  type Member,
  type PersonClaim,
  type Report,
  type ActionClaim,
} from './types.ts';
const norm = (x: string) => x.normalize('NFKC').replace(/\s+/g, ' ').trim();
export function projectCore(text: string): string {
  return norm(text)
    .replace(/\d{2,4}年|\d{1,2}月\d{1,2}日|\d{1,2}月|[A-DS]级|相关|项目|合作|联名|新品|暂定/g, '')
    .replace(/[\s\p{P}\p{S}]/gu, '');
}
export function validEvidence(source: Source, e: Evidence): boolean {
  const segment = source.segments.find(s => s.id === e.segmentId);
  return !!segment && !!e.quote.trim() && norm(segment.text).includes(norm(e.quote));
}
export function dateValue(value: string): string | undefined {
  const m = value.match(/^(\d{4})[-年/](\d{1,2})[-月/](\d{1,2})日?$/);
  if (!m) return;
  const s = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : undefined;
}
const datesIn = (text: string) =>
  [...text.matchAll(/\d{4}[-年/]\d{1,2}[-月/]\d{1,2}日?/g)].map(x => dateValue(x[0])).filter(Boolean) as string[];
const add = (date: string, days: number) =>
  new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
const monday = (date: string) => add(date, -((new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7));
export function sheetPeriodContains(title: string, date: string): boolean {
  const range = title.match(
    /(?:(\d{4})[.年/-])?(\d{1,2})[.月/](\d{1,2})日?\s*[-—–~至]\s*(?:(\d{4})[.年/-])?(\d{1,2})[.月/](\d{1,2})日?/,
  );
  if (!range) return false;
  const year = Number(range[1] || date.slice(0, 4));
  const start = dateValue(`${year}-${range[2]}-${range[3]}`);
  const end = dateValue(`${range[4] || year + (Number(range[5]) < Number(range[2]) ? 1 : 0)}-${range[5]}-${range[6]}`);
  return !!start && !!end && date >= start && date <= end;
}
export function resolveDeadline(text: string | undefined, meetingDate?: string): { value: string; concern?: string } {
  if (!text) return { value: '未注明' };
  const raw = text
    .trim()
    .replace(/(?:之前|以前|前|截止|截至|完成|交付|提交|最晚|于)/g, '')
    .trim();
  const exact = dateValue(raw);
  if (exact) return { value: exact };
  if (!meetingDate) return { value: text, concern: '缺少明确会议日期，截止时间待确认' };
  const day = ({ 今天: 0, 当天: 0, 明天: 1, 次日: 1, 后天: 2 } as Record<string, number>)[raw];
  if (day !== undefined) return { value: add(meetingDate, day) };
  const week = raw.match(/^(本周|这周|下周|周|星期)([一二三四五六日天])$/);
  if (week) {
    const weekday = '一二三四五六日'.indexOf(week[2] === '天' ? '日' : week[2]);
    const d = add(monday(meetingDate), weekday + (week[1] === '下周' ? 7 : 0));
    if (d < meetingDate && ['周', '星期'].includes(week[1])) return { value: text, concern: '周几指向的日期存在歧义' };
    return { value: d };
  }
  const short = raw.match(/^(\d{1,2})月(\d{1,2})日?$/);
  if (short) {
    const d = dateValue(`${meetingDate.slice(0, 4)}-${short[1]}-${short[2]}`);
    if (d && d >= meetingDate) return { value: d };
  }
  return { value: text, concern: '截止时间保留原文，具体日期待确认' };
}
export function matchPerson(p: PersonClaim, source: Source, members: Member[]): { member?: Member; concern?: string } {
  if (!validEvidence(source, p.evidence)) return { concern: `${p.name}的负责人依据无法核验` };
  const segment = source.segments.find(s => s.id === p.evidence.segmentId)!;
  if (p.id && segment.mentions.length) {
    if (!segment.mentions.some(m => m.id === p.id)) return { concern: `${p.name}的人员引用无法核验` };
    const member = members.find(m => m.id === p.id);
    return member ? { member } : { concern: `${p.name}不在本群` };
  }
  if (!norm(p.evidence.quote).includes(norm(p.name))) return { concern: `${p.name}未出现在负责人依据中` };
  const baseName = (s: string) =>
    norm(s)
      .replace(/\s*\([^()]*\)\s*$/, '')
      .trim();
  const exact = members.filter(m => norm(m.name) === norm(p.name));
  const found = exact.length ? exact : members.filter(m => baseName(m.name) === baseName(p.name));
  return found.length === 1
    ? { member: found[0] }
    : { concern: found.length ? `${p.name}在群内同名` : `${p.name}未准确匹配本群成员` };
}
export function resolveMeetingDate(raw: Pick<Extraction, 'meetingDate'>, meeting: Source): string | undefined {
  const m = raw.meetingDate;
  if (m && validEvidence(meeting, m.evidence) && datesIn(m.evidence.quote).includes(m.value)) return dateValue(m.value);
}
type WeeklyClaim = NonNullable<ActionClaim['weekly']>;
/**
 * Shared weekly-table checks (legacy action owners and brief coordinators):
 * unique row, project name supported by that row, weekly period covers the meeting,
 * and every owner quote stays inside the same row or explicit project heading.
 * Returns the first concern, or undefined when the weekly owners may be used.
 */
export function weeklyScopeConcern(
  w: WeeklyClaim,
  project: string,
  weekly: Source,
  meetingDate: string | undefined,
): string | undefined {
  const projectEvidence = validEvidence(weekly, w.evidence) && norm(w.evidence.quote).includes(norm(w.project));
  const core = projectCore(project),
    row = weekly.segments.find(s => s.id === w.evidence.segmentId);
  // Accept source-supported short names (乐刻合作 → A级乐刻联名;
  // 小鸟项目 → row explicitly describing 愤怒的小鸟), not invented aliases.
  const projectMatches =
    norm(w.project) === norm(project) ||
    (core.length >= 2 && (projectCore(w.project).includes(core) || (!!row && projectCore(row.text).includes(core))));
  if (!w.unique || !projectEvidence || !projectMatches) return '项目或周会负责人对应关系待确认';
  const historical = weekly.segments.some(s => datesIn(s.text + ' ' + s.heading.join(' ')).length > 0);
  const partialPeriod = weekly.segments.some(s => /\d{1,2}[.月/]\d{1,2}(?:日)?\s*[-—–~至]/.test(s.text));
  const undated = w.period === 'undated' && !historical && !partialPeriod;
  const period = dateValue(w.period);
  const matched =
    period &&
    meetingDate &&
    monday(period) === monday(meetingDate) &&
    w.periodEvidence &&
    validEvidence(weekly, w.periodEvidence) &&
    datesIn(w.periodEvidence.quote).includes(period);
  const selectedSheet =
    weekly.ref.kind === 'sheets' &&
    !!weekly.ref.sheetId &&
    !!meetingDate &&
    sheetPeriodContains(weekly.title, meetingDate);
  if (!undated && !matched && !selectedSheet) return '周会周期与本次会议无法明确对应';
  // Keep owner evidence within the identified project row or an explicit project heading.
  const related = w.owners.every(p => {
    const s = weekly.segments.find(x => x.id === p.evidence.segmentId);
    return (
      p.evidence.segmentId === w.evidence.segmentId ||
      (!!s && (s.heading.some(h => norm(h) === norm(w.project)) || norm(p.evidence.quote).includes(norm(w.project))))
    );
  });
  if (!related) return '周会人员与项目不在同一明确范围内';
}
export function resolveReport(raw: Extraction, meeting: Source, weekly: Source, members: Member[]): Report {
  const meetingDate = resolveMeetingDate(raw, meeting);
  for (const c of raw.conclusions)
    if (!validEvidence(meeting, c.evidence)) throw new AgentError('evidence', '会议结论缺少有效原文依据，未发送通知。');
  const actions = raw.actions.map(a => {
    if (!validEvidence(meeting, a.evidence)) throw new AgentError('evidence', '会后事项缺少有效原文依据，未发送通知。');
    const concerns = [...a.uncertainty];
    let people: PersonClaim[] = [],
      source = meeting;
    if (a.assignment === 'explicit') people = a.owners;
    else if (a.assignment === 'uncertain') concerns.push('纪要指派不明确，需确认负责人');
    else if (a.weekly) {
      source = weekly;
      const concern = weeklyScopeConcern(a.weekly, a.project, weekly, meetingDate);
      if (concern) concerns.push(concern);
      else people = a.weekly.owners;
    }
    const matched = people.map(p => matchPerson(p, source, members));
    concerns.push(...matched.flatMap(x => (x.concern ? [x.concern] : [])));
    if (!people.length) concerns.push('负责人待确认');
    const owners = matched.some(x => x.concern)
      ? []
      : [...new Map(matched.flatMap(x => (x.member ? [x.member] : [])).map(m => [m.id, m])).values()];
    const deadline =
      a.deadline &&
      validEvidence(meeting, a.deadline.evidence) &&
      norm(a.deadline.evidence.quote).includes(norm(a.deadline.text))
        ? resolveDeadline(a.deadline.text, meetingDate)
        : resolveDeadline(undefined, meetingDate);
    if (a.deadline && deadline.value === '未注明') concerns.push('日期依据无法核验');
    if (deadline.concern) concerns.push(deadline.concern);
    const actionableConcerns =
      owners.length && a.assignment === 'absent'
        ? concerns.filter(c => !/^纪要未(?:明确)?指派负责人(?:，周会负责人.+仅作参考)?$/.test(c))
        : concerns;
    return {
      project: a.project,
      task: a.task,
      owners,
      ownerLabel: people.map(p => p.name).join('、') || '待确认',
      deadline: deadline.value,
      concerns: [...new Set(actionableConcerns)],
      evidence: a.evidence.quote,
    };
  });
  return {
    title: meeting.title,
    meetingDate,
    conclusions: raw.conclusions.map(c => ({ project: c.project, text: c.text })),
    actions,
    sourceUrl: meeting.ref.url,
    weeklyUrl: weekly.ref.url,
  };
}
