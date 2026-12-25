// Offsets refer to normalized, extracted text, never to PDF pages. Segments
// stay separate so the truncation marker cannot become evidence.
const marker = '\n\n[正文过长，已保留开头和结尾，省略中间部分]\n\n';
export function visibleText(text, maxChars) {
  if (!Number.isSafeInteger(maxChars) || maxChars < 1) throw Error('正文长度上限无效');
  const length = text.length;
  const truncated = length > maxChars;
  let segments = [[0, length]];
  if (truncated) {
    if (maxChars <= marker.length + 4) throw Error('正文长度上限过小');
    const budget = maxChars - marker.length;
    let head = Math.ceil(budget * 0.6);
    let tail = length - (budget - head);
    const lowSurrogate = /[\uDC00-\uDFFF]/;
    if (lowSurrogate.test(text[head])) head--;
    if (lowSurrogate.test(text[tail])) tail++;
    segments = [[0, head], [tail, length]];
  }
  const content = segments.map(([a,b]) => text.slice(a,b)).join(marker);
  return { content, coverage: { length, segments, truncated } };
}

export function describeCoverage({ length, truncated, segments }) {
  const scope = truncated
    ? '部分审阅 · 已读 1–' + segments[0][1] + '、' + (segments[1][0]+1) + '–' + length +
      '，未读 ' + (segments[0][1]+1) + '–' + segments[1][0]
    : '提取文本已全部送入模型';
  return scope + '（提取文本共 ' + length + ' 个 UTF-16 单位，不含未识别图片）';
}

function indexSegment(text, start, end) {
  const offsets = [], chars = [];
  for (let i=start; i<end; i++) {
    if (/\s/u.test(text[i])) continue;
    offsets.push(i);
    chars.push(text[i]);
  }
  return { offsets, normalized: chars.join('') };
}

export function locateEvidence(items, text, coverage) {
  const index = coverage.segments.map(([a,b])=>indexSegment(text,a,b));
  return items.map(item => {
    const [explanation,quote,...extra] = item.split('依据：');
    if (!explanation.trim() || !quote || extra.length) return [];
    const key = quote.replace(/\s/gu,'').replace(/^[“「"]|[”」"]$/gu,'');
    if (!key || [...key].length > 30) return [];
    const hits = [];
    for (const {offsets,normalized} of index) {
      // Cap display, including for very short or repeated section titles.
      for (let pos = normalized.indexOf(key); pos >= 0; pos = normalized.indexOf(key,pos+1)) {
        hits.push([offsets[pos]+1,offsets[pos+key.length-1]+1]);
        if (hits.length === 3) return hits;
      }
    }
    return hits;
  });
}

export function withEvidence(parsed, text, coverage) {
  const citations = locateEvidence(parsed.items,text,coverage);
  const items = parsed.items.map((item,i)=>{
    const matches = citations[i];
    if (!matches.length) return '第 ' + (i+1) + ' 项引文无法在已读正文定位，待人工核对（未采用模型结论）';
    const locations = matches.map(([a,b])=>a+'–'+b).join('、');
    return item + '\n' + (matches.length > 1 ? '候选位置（最多三处）' : '引文位置') + ' ' + locations;
  });
  return {title:parsed.title,items,citations,coverage,truncated:coverage.truncated};
}

export function resultText(summary) {
  return [describeCoverage(summary.coverage),'引文仅校验文字位置，结论请人工复核。', ...summary.items, ...(summary.checks?[summary.checks]:[])].join('\n\n');
}
