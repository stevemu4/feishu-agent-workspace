import { AgentError, type Source, type SourceRef, type Segment } from './types.ts';
import { detectHeader } from './table.ts';

export function inline(elements: any[]): { text: string; mentions: Segment['mentions'] } {
  const mentions: Segment['mentions'] = [];
  const text = elements
    .map(e => {
      if (e.text_run) return e.text_run.content || '';
      if (e.mention_user?.user_id) {
        const id = e.mention_user.user_id,
          name = e.mention_user.name || '';
        mentions.push({ id, name });
        return name ? `@${name}(${id})` : `@${id}`;
      }
      if (e.mention_doc) return e.mention_doc.title || '';
      if (e.equation) return e.equation.content || '';
      return '';
    })
    .join('');
  return { text, mentions };
}

export function docxSource(ref: SourceRef, title: string, blocks: any[]): Source {
  const byId = new Map(blocks.map(b => [b.block_id, b]));
  const segments: Segment[] = [],
    headings: string[] = [],
    visited = new Set<string>();
  const body = (b: any) => Object.values(b).find((x: any) => Array.isArray(x?.elements)) as any;
  function cellText(id: string, seen = new Set<string>()): ReturnType<typeof inline> {
    if (seen.has(id)) return { text: '', mentions: [] };
    seen.add(id);
    const b = byId.get(id);
    if (!b) return { text: '', mentions: [] };
    const own = inline(body(b)?.elements || []);
    const children = (b.children || []).map((child: string) => cellText(child, seen));
    return {
      text: [own.text, ...children.map((x: any) => x.text)].filter(Boolean).join(' / '),
      mentions: [...own.mentions, ...children.flatMap((x: any) => x.mentions)],
    };
  }
  function walk(id: string) {
    if (visited.has(id)) return;
    visited.add(id);
    const b = byId.get(id);
    if (!b) return;
    if (b.table) {
      const cols = b.table.property?.column_size;
      const cells: string[] = b.table.cells || b.children || [];
      if (!Number.isInteger(cols) || cols < 1 || cells.length % cols !== 0)
        throw new AgentError('format', '文档表格结构不完整，未生成通知。');
      const rowContents: string[] = [];
      for (let i = 0; i < cells.length; i += cols) {
        const parts = cells.slice(i, i + cols).map(c => cellText(c));
        const text = parts.map((x, col) => `列${col + 1}=${x.text || '（空）'}`).join(' | ');
        rowContents.push(text);
        segments.push({
          id: `${id}:row:${i / cols + 1}`,
          text,
          heading: [...headings, `表格 ${id}`, ...(i ? [`首行：${rowContents[0]}`] : [])],
          mentions: parts.flatMap(x => x.mentions),
        });
      }
      return;
    }
    const content = inline(body(b)?.elements || []);
    const levelKey = Object.keys(b).find(k => /^heading[1-9]$/.test(k));
    if (levelKey && content.text.trim()) {
      const level = Number(levelKey.slice(7));
      headings.length = level - 1;
      headings[level - 1] = content.text;
    }
    if (content.text.trim())
      segments.push({ id, text: content.text, heading: headings.filter(Boolean), mentions: content.mentions });
    for (const child of b.children || []) walk(child);
  }
  const roots = blocks.filter(b => !b.parent_id || !byId.has(b.parent_id));
  for (const b of roots) walk(b.block_id);
  if (!segments.length) throw new AgentError('empty', '文档没有可读取的文字正文。');
  return { ref, title, segments };
}

export function transcriptSource(ref: SourceRef, title: string, text: string): Source {
  if (!text.trim()) throw new AgentError('not_ready', '妙记文字记录尚未生成。');
  const segments = text
    .split(/\r?\n/)
    .filter(x => x.trim())
    .map((text, index) => ({ id: `line:${index + 1}`, text, heading: [], mentions: [] }));
  return { ref, title, segments };
}

export function columnName(index: number): string {
  let out = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  return out;
}
export function sheetCell(value: any): ReturnType<typeof inline> {
  if (value == null) return { text: '', mentions: [] };
  if (typeof value !== 'object') return { text: String(value), mentions: [] };
  if (Array.isArray(value)) {
    const parts = value.map(sheetCell);
    return { text: parts.map(x => x.text).join(''), mentions: parts.flatMap(x => x.mentions) };
  }
  if (value.type === 'embed-image' || value.type === 'image') return { text: '[图片：未读取图中文字]', mentions: [] };
  const id = value.user_id || value.mention_user?.user_id;
  if (id && /^ou_/.test(id))
    return { text: `@${value.text || value.name || id}`, mentions: [{ id, name: value.text || value.name || '' }] };
  // Do not turn unknown rich cells into arbitrary JSON or lose them silently.
  const text = value.text ?? value.value ?? value.link?.text ?? value.mention?.name;
  if (typeof text === 'string' || typeof text === 'number') return { text: String(text), mentions: [] };
  throw new AgentError('format', '周会表格包含暂不支持的单元格类型，请把项目与负责人保存为文字或人员引用。');
}
export function sheetsSource(ref: SourceRef, title: string, rows: any[][], merges: any[] = []): Source {
  const grid = rows.map(r => r.map(sheetCell));
  // Only expand actual API-declared merges, never forward-fill ordinary blank cells.
  for (const m of merges) {
    const value = grid[m.start_row_index]?.[m.start_column_index];
    if (!value) continue;
    for (let r = m.start_row_index; r < m.end_row_index; r++) {
      grid[r] ||= [];
      for (let c = m.start_column_index; c < m.end_column_index; c++) grid[r][c] = value;
    }
  }
  const segments: Segment[] = [];
  const labelled: { row: number; cells: { column: string; value: string }[] }[] = [];
  for (let i = 0; i < grid.length; i++) {
    const row = grid[i];
    if (!row?.some(x => x?.text.trim())) continue;
    labelled.push({ row: i + 1, cells: row.map((x, c) => ({ column: columnName(c), value: x?.text || '' })) });
    segments.push({
      id: `${ref.sheetId}!row:${i + 1}`,
      text: row.map((x, c) => `${columnName(c)}${i + 1}=${x?.text || '（空）'}`).join(' | '),
      heading: [title],
      mentions: row.flatMap(x => x?.mentions || []),
    });
  }
  if (!segments.length) throw new AgentError('empty', '指定的周会工作表没有文字内容。');
  // Header labels help separate 统筹/负责人 columns from 策划/内容/媒介 executor columns.
  const header = detectHeader(labelled.map(x => x.cells));
  if (!header) return { ref, title, segments };
  return { ref, title, segments, columns: header.columns, headerRow: labelled[header.index].row };
}
