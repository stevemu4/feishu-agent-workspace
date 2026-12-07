// Offline evaluation helpers: measure what automatic extraction produces on its own,
// separately from the operator's full-text correction. Pure functions; no network, no state.
import type { Extraction, Report, Source } from './types.ts';
import { projectCore } from './resolve.ts';
import { detectHeader, rowCells } from './table.ts';

export interface ExpectedEntry {
  section: 'projects' | 'other' | 'next';
  project: string;
  coordinators: string[];
}

const NAME = '[\\p{Script=Han}A-Za-z·（）()]{2,12}';
const TRAILING_NAMES = new RegExp(`[。；;！!]\\s*(${NAME}(?:[、,，\\s]+${NAME})*)\\s*$`, 'u');
const splitNames = (s: string) => s.split(/[、,，\s]+/).filter(Boolean);
const baseName = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .replace(/[(（][^()（）]*[)）]$/, '');

/**
 * Reads a corrected summary in the house format:
 *   1. 项目甲：正文。 统筹      → projects
 *   （1）项目提报：正文。 统筹   → other
 *   下一周总结：姓名            → next
 */
export function parseExpected(text: string): ExpectedEntry[] {
  const out: ExpectedEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    const next = line.match(/^\s*下一?周总结[：:]\s*(.+)$/);
    if (next) {
      out.push({ section: 'next', project: '下一周总结', coordinators: splitNames(next[1].trim()) });
      continue;
    }
    const m =
      line.match(/^\s*()\d{1,2}\s*[.．、]\s*([^：:]{1,30})[：:]\s*(.*)$/) ||
      line.match(/^\s*([（(])\d{1,2}[）)]\s*([^：:]{1,30})[：:]\s*(.*)$/);
    if (!m) continue;
    const names = m[3].match(TRAILING_NAMES);
    out.push({
      section: m[1] ? 'other' : 'projects',
      project: m[2].trim(),
      coordinators: names ? splitNames(names[1]) : [],
    });
  }
  return out;
}

const sameProject = (a: string, b: string) => {
  const x = projectCore(a) || a,
    y = projectCore(b) || b;
  return x === y || (Math.min(x.length, y.length) >= 2 && (x.includes(y) || y.includes(x)));
};

export interface Comparison {
  matched: { project: string; expected: ExpectedEntry; sectionOk: boolean; coordinatorOk: boolean; got: string[] }[];
  missing: ExpectedEntry[];
  extra: { project: string; section: string }[];
}
/** Project-level comparison: which expected paragraphs exist, in the right group, with the right coordinator. */
export function compareWithExpected(report: Report, expected: ExpectedEntry[]): Comparison {
  const briefs = report.briefs || [];
  const used = new Set<number>();
  const result: Comparison = { matched: [], missing: [], extra: [] };
  for (const e of expected) {
    const i = briefs.findIndex(
      (b, n) => !used.has(n) && (e.section === 'next' ? b.section === 'next' : sameProject(b.project, e.project)),
    );
    if (i < 0) {
      result.missing.push(e);
      continue;
    }
    used.add(i);
    const b = briefs[i];
    const got = b.section === 'next' && !b.ownerLabel ? splitNames(b.text) : splitNames(b.ownerLabel);
    const want = e.coordinators.map(baseName).sort();
    result.matched.push({
      project: e.project,
      expected: e,
      sectionOk: b.section === e.section,
      coordinatorOk: JSON.stringify(got.map(baseName).sort()) === JSON.stringify(want),
      got,
    });
  }
  briefs.forEach((b, n) => {
    if (!used.has(n)) result.extra.push({ project: b.project, section: b.section });
  });
  return result;
}

/** Meeting segments that no brief cites. A high count usually means dropped facts. */
export function uncitedSegments(raw: Extraction, meeting: Source): { id: string; text: string }[] {
  const cited = new Set([
    ...(raw.briefs || []).flatMap(b => b.evidence.filter(e => e.source === 'meeting').map(e => e.segmentId)),
    ...(raw.meetingDate ? [raw.meetingDate.evidence.segmentId] : []),
  ]);
  return meeting.segments
    .filter(s => s.id !== 'source:title' && !cited.has(s.id) && s.text.replace(/\s+/g, '').length >= 6)
    .map(s => ({ id: s.id, text: s.text }));
}

/** Older audit snapshots of a weekly sheet predate Source.columns; recover the header from segment text. */
export function withColumns(source: Source): Source {
  if (source.ref.kind !== 'sheets' || source.columns) return source;
  const rows = source.segments
    .map(s => ({ row: Number(s.id.match(/!row:(\d+)$/)?.[1]), cells: rowCells(s.text) }))
    .filter(x => x.row);
  const header = detectHeader(rows.map(x => x.cells));
  return header ? { ...source, columns: header.columns, headerRow: rows[header.index].row } : source;
}

/** Operator-review JSON is an expected result only; never feed it into automatic extraction. */
export function parseExpectedReview(review: unknown): ExpectedEntry[] {
  const r = review as { layout?: ExpectedEntry[]; segments?: { text: string }[] };
  if (!Array.isArray(r?.layout) || !Array.isArray(r?.segments)) return [];
  return r.layout.map(entry => {
    const escaped = entry.project.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const scope = new RegExp(`(?:^|｜)${escaped}[；：:]`);
    const row = r.segments!.find(s => typeof s.text === 'string' && scope.test(s.text));
    const names = row?.text.match(/统筹负责人[：:]([^。\n]+)/)?.[1];
    return { section: entry.section, project: entry.project, coordinators: names ? splitNames(names.trim()) : [] };
  });
}
