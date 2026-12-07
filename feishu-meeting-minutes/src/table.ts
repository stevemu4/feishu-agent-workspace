// Table structure helpers for weekly sources.
//
// Segment text is never changed here: sourceFingerprint() hashes segments, and the
// operator-review correction is bound to that hash. Header information therefore lives
// beside the segments (Source.columns for Sheets, the existing 首行 heading for docx tables).
import type { Segment, Source } from './types.ts';

const norm = (x: string) => x.normalize('NFKC').replace(/\s+/g, ' ').trim();
const core = (x: string) => norm(x).replace(/[\s\p{P}\p{S}]/gu, '');

const HEADER_WORD =
  /项目|模块|板块|业务|负责|统筹|策划|对接|执行|内容|媒介|设计|进度|周期|备注|事项|状态|时间|计划|PM|owner/i;
// A column naming the project/module itself (not its progress, plan or people).
const PROJECT_COLUMN = /项目|模块|板块|业务/;
const NOT_PROJECT_COLUMN = /负责|统筹|对接|牵头|进度|周期|计划|备注|情况|内容|事项|时间|状态|人|PM/i;
// A column naming who coordinates. 内容负责人 / 媒介对接 are module roles, checked below.
const COORDINATOR_COLUMN = /统筹|负责|PM|项目经理|对接|牵头|owner/i;
const COORDINATOR_WORDS = /统筹|负责人?|PM|项目经理|对接人?|牵头人?|owner|项目|总/gi;

export interface Cell {
  column: string;
  value: string;
  header?: string;
}

/** Detects a short label row such as 项目 | 统筹 | 策划 | 进度 among the first rows. */
export function detectHeader(
  rows: { column: string; value: string }[][],
): { index: number; columns: Record<string, string> } | undefined {
  for (const [index, row] of rows.slice(0, 10).entries()) {
    const filled = row.filter(c => c.value.trim());
    // Long explanatory headers (e.g. risk/decision notes) must not hide the short role columns.
    const labels = filled.filter(c => c.value.trim().length <= 15);
    if (labels.length < 2 || labels.filter(c => HEADER_WORD.test(c.value)).length < 2) continue;
    return { index, columns: Object.fromEntries(filled.map(c => [c.column, norm(c.value)])) };
  }
}

/** Splits `A5=偶像 | B5=小方` (Sheets) or `列1=偶像 | 列2=小方` (docx tables) into cells. */
export function rowCells(text: string): { column: string; value: string }[] {
  const keys = [...text.matchAll(/(?:^| \| )(列\d+|[A-Z]{1,3})(\d*)=/g)];
  return keys.map((m, i) => {
    const start = m.index! + m[0].length;
    const end = i + 1 < keys.length ? keys[i + 1].index! : text.length;
    const value = text.slice(start, end);
    return { column: m[1], value: value === '（空）' ? '' : value };
  });
}

/** Column headers for one row, when the table has a recognisable header row above it. */
export function rowScope(source: Source, segment: Segment): Cell[] | undefined {
  let header: Record<string, string> | undefined;
  if (source.ref.kind === 'sheets' && source.columns) {
    const row = Number(segment.id.match(/!row:(\d+)$/)?.[1]);
    if (!row || !source.headerRow || row <= source.headerRow) return;
    header = source.columns;
  } else {
    const first = segment.heading.find(h => h.startsWith('首行：'));
    if (!first) return;
    header = detectHeader([rowCells(first.slice(3))])?.columns;
  }
  if (!header) return;
  return rowCells(segment.text).map(c => ({ ...c, header: header![c.column] }));
}

export function projectCells(cells: Cell[]): string[] {
  return cells
    .filter(c => c.header && PROJECT_COLUMN.test(c.header) && !NOT_PROJECT_COLUMN.test(c.header) && c.value.trim())
    .map(c => c.value);
}

const overlap = (a: string, b: string) => a.length >= 2 && b.length >= 2 && (a.includes(b) || b.includes(a));

/**
 * Whether a column can carry the coordinator of `projectCore`:
 * 统筹 / 负责人 → any project; 内容负责人 → only the 内容 module; 策划 / 媒介 → only that module.
 */
export function coordinatorColumn(header: string, projectCore: string): boolean {
  if (COORDINATOR_COLUMN.test(header)) {
    const role = core(header.replace(COORDINATOR_WORDS, ''));
    return !role || overlap(role, projectCore);
  }
  return overlap(core(header), projectCore);
}

/** Model-only weekly context. Historical progress/plans are not meeting facts.
 * Keep original cell substrings so quoted project/owner evidence still validates
 * against the complete source. Never mutate source segments or their fingerprints.
 */
export function weeklyReference(source: Source): Source {
  const historical = /进度|计划|风险|备注|事项|状态|时间|待协调|决策/;
  return {
    ...source,
    segments: source.segments.map(segment => {
      const cells = rowScope(source, segment);
      if (!cells) return segment;
      const starts = [...segment.text.matchAll(/(?:^| \| )(列\d+|[A-Z]{1,3})(\d*)=/g)];
      const pieces = starts.flatMap((m, i) => {
        const cell = cells[i];
        // Unlabelled trailing columns can also contain unclassified old tasks.
        if (!cell?.header || historical.test(cell.header)) return [];
        const start = m.index! + (m[0].startsWith(' | ') ? 3 : 0);
        const end = i + 1 < starts.length ? starts[i + 1].index! : segment.text.length;
        return [segment.text.slice(start, end)];
      });
      return { ...segment, text: pieces.join(' | ') };
    }),
  };
}
