import {newsProblem, withoutTopics} from './news-facts.js';

export class TtlDedupCache {
  constructor({ ttlMs = 60 * 60 * 1000, maxSize = 5000 } = {}) {
    this.ttlMs = ttlMs;
    this.maxSize = maxSize;
    this.items = new Map();
  }

  seen(key, now = Date.now()) {
    this.prune(now);
    const expiresAt = this.items.get(key);
    if (expiresAt && expiresAt > now) return true;
    this.items.set(key, now + this.ttlMs);
    this.prune(now, this.items.size > this.maxSize);
    return false;
  }

  delete(key) {
    this.items.delete(key);
  }

  prune(now = Date.now(), force = false) {
    for (const [key, expiresAt] of this.items) {
      if (expiresAt <= now || force) this.items.delete(key);
      if (this.items.size <= this.maxSize * 0.8) break;
    }
  }
}

export function isBotSender(event) {
  const sender = event?.sender || event?.event?.sender || {};
  return ['app', 'bot'].includes(String(sender.sender_type || '').toLowerCase());
}

export function getSenderOpenId(event) {
  const sender = event?.sender || event?.event?.sender || {};
  return String(sender.sender_id?.open_id || sender.open_id || '');
}

export function isValidDateString(value) {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(value || '')) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day;
}

export function extractAllowedUrls(searchContext) {
  return new Set(
    [...String(searchContext || '').matchAll(/^(?:URL|Foodaily 条目|原始来源|汇总页)：(https?:\/\/\S+)$/gm)]
      .map((match) => match[1]),
  );
}

export function assertReportSources(report, allowedUrls) {
  for (const match of String(report || '').matchAll(/\[来源\]\((https?:\/\/[^)\s]+)\)/g)) {
    if (!allowedUrls.has(match[1])) {
      throw new Error(`模型返回了检索材料之外的来源链接：${match[1]}`);
    }
  }
}

export function assertConsumerReportQuality(report, targetDate = '', allowedLookbackDays = 3) {
  const text = String(report || '');
  const violations = [];
  const sourceCounts = new Map();

  if (/(目标日前后|目标日期附近|核心观察日)/.test(text)) {
    violations.push('包含面向内部检索的日期占位措辞');
  }

  let section = '';
  for (const line of text.split('\n').map((item) => item.trim()).filter(Boolean)) {
    if (line === '🥤 茶饮行业上新动态') section = 'tea';
    if (line === '📦 快消品牌信息资讯') section = 'fmcg';
    if (line === '📊 今日总结') section = 'summary';
    if (!/^(?:[①②③④⑤⑥⑦⑧⑨⑩]|\d{1,2}[.、])/.test(line) || /^(?:[①②③④⑤⑥⑦⑧⑨⑩]|\d{1,2}[.、])\s*暂无可靠数据[。.]?$/.test(line)) continue;
    if (
      section === 'tea'
      && /【(?:元气森林|雀巢咖啡|DQ|肯德基|百事(?:集团)?|伊利|蒙牛|农夫山泉|东鹏饮料|可口可乐|养乐多|TikTok(?: Shop)?|抖音(?:电商)?|天猫|京东|拼多多|美团(?:闪购)?|山姆|盒马|SHEIN)】/i.test(line)
    ) {
      violations.push(`非现制茶饮品牌被归入茶饮板块：${line.slice(0, 40)}`);
    }
    const sourceMatch = line.match(/\[来源\]\((https?:\/\/[^)\s]+)\)/);
    if (!sourceMatch) {
      violations.push(`条目缺少来源：${line.slice(0, 40)}`);
      continue;
    }

    const content = line.slice(0, sourceMatch.index).replace(/[｜|\s]+$/, '');
    const row = content.match(/【([^】]+)】\s*([^：:]+)[：:]\s*(?:20\d\d-\d\d-\d\d(?:报道|活动)，)?(.*)$/);
    if (row) {
      const problem = newsProblem(row[3], row[2].trim(), row[1]);
      if (problem) violations.push(problem);
    } else if (withoutTopics(content) !== content) {
      violations.push('条目含话题标签');
    }
    const url = sourceMatch[1];
    const quality = classifySourceUrl(url);
    if (quality.level === 'homepage' || quality.level === 'invalid') {
      violations.push(`来源不是具体文章页：${url}`);
    } else if (quality.level === 'discovery') {
      violations.push(`发现型或用户内容来源不能作为消费日报最终事实来源：${url}`);
    }
    const sourceDate = extractSourceDateFromUrl(url);
    if (sourceDate && targetDate && sourceDate > targetDate) violations.push(`来源发布日期晚于报告日期：${url}`);
    if (
      isOlderThanTargetWindow(sourceDate, targetDate, allowedLookbackDays)
      && !hasFutureOrPlannedWording(line)
    ) {
      violations.push(`较早来源不足以证明目标日事件已发生：${url}`);
    } else if (
      isOlderThanTargetWindow(sourceDate, targetDate, 0)
      && !hasFutureOrPlannedWording(line)
      && !hasExplicitWindowDateWording(line, targetDate, allowedLookbackDays)
    ) {
      violations.push(`近72小时补充资讯未在正文标注实际日期：${url}`);
    }
    sourceCounts.set(url, (sourceCounts.get(url) || 0) + 1);
  }

  for (const [url, count] of sourceCounts) {
    if (count > 2) violations.push(`同一来源被重复用于 ${count} 条资讯：${url}`);
  }

  if (violations.length) {
    throw new Error(`消费日报质量校验失败：${violations.join('；')}`);
  }
}

export function extractSourceDateFromUrl(value) {
  try {
    const pathname = new URL(value).pathname;
    const separated = pathname.match(/(?:^|\/)(20\d{2})[-_/](\d{1,2})[-_/](\d{1,2})(?=[^\d]|$)/);
    const compact = pathname.match(/(?:^|[^\d])(20\d{2})(\d{2})(\d{2})(?:[^\d]|$)/);
    const match = separated || compact;
    if (!match) return '';
    const date = `${match[1]}-${String(match[2]).padStart(2, '0')}-${String(match[3]).padStart(2, '0')}`;
    return isValidDateString(date) ? date : '';
  } catch {
    return '';
  }
}

function isOlderThanTargetWindow(sourceDate, targetDate, toleranceDays) {
  if (!sourceDate || !isValidDateString(targetDate)) return false;
  const source = new Date(`${sourceDate}T00:00:00.000Z`);
  const target = new Date(`${targetDate}T00:00:00.000Z`);
  return target.getTime() - source.getTime() > toleranceDays * 86400000;
}

function hasFutureOrPlannedWording(line) {
  return /(将于|计划|预计|预告|拟于|定于|安排于|举办日期|尚未|待确认)/.test(line);
}

function hasExplicitWindowDateWording(line, targetDate, lookbackDays) {
  if (!isValidDateString(targetDate)) return false;
  const claim = String(line).split(/｜\[来源\]\(/)[0];
  const target = new Date(`${targetDate}T00:00:00.000Z`);
  for (let offset = -Math.max(Number(lookbackDays) || 0, 0); offset <= 0; offset += 1) {
    const date = new Date(target);
    date.setUTCDate(date.getUTCDate() + offset);
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth() + 1;
    const day = date.getUTCDate();
    const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if ([iso, `${year}年${month}月${day}日`, `${month}月${day}日`].some((dateText) => claim.includes(dateText))) {
      return true;
    }
  }
  return false;
}

export function sanitizeConsumerReportQuality(report) {
  const sourceCounts = new Map();
  const itemPattern = /^(?:[①②③④⑤⑥⑦⑧⑨⑩]|\d{1,2}[.、])\s*/;
  const filteredLines = String(report || '')
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      if (!itemPattern.test(trimmed) || /暂无可靠数据/.test(trimmed)) return true;
      if (/(目标日前后|目标日期附近|核心观察日)/.test(trimmed)) return false;

      const sourceMatch = trimmed.match(/\[来源\]\((https?:\/\/[^)\s]+)\)/);
      if (!sourceMatch) return false;
      const quality = classifySourceUrl(sourceMatch[1]);
      if (quality.level === 'homepage' || quality.level === 'invalid' || quality.level === 'discovery') return false;

      const count = sourceCounts.get(sourceMatch[1]) || 0;
      if (count >= 2) return false;
      sourceCounts.set(sourceMatch[1], count + 1);
      return true;
    });

  return normalizeConsumerNewsSections(filteredLines, itemPattern);
}

function normalizeConsumerNewsSections(lines, itemPattern) {
  const output = [];
  const circles = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];

  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    if (!/^[🥤📦]/u.test(line.trim())) {
      output.push(line);
      index += 1;
      continue;
    }

    output.push(line.trim());
    index += 1;
    const block = [];
    while (index < lines.length && !/^[🥤📦📊]/u.test(lines[index].trim())) {
      block.push(lines[index]);
      index += 1;
    }

    const realItems = block
      .map((item) => item.trim())
      .filter((item) => itemPattern.test(item) && !/暂无可靠数据/.test(item));
    const items = realItems.length ? realItems : ['① 暂无可靠数据'];
    items.forEach((item, itemIndex) => {
      const content = item.replace(itemPattern, '');
      output.push(`${circles[itemIndex] || `${itemIndex + 1}.`} ${content}`);
    });
  }

  return output.join('\n');
}

export function assertSelfMediaReportSafety(report) {
  const text = String(report || '');
  const violations = [];
  if (!/^自媒体热点雷达｜20\d{2}-\d{2}-\d{2}｜截至 \d{2}:\d{2}/m.test(text)) {
    violations.push('标题缺少北京时间数据截点');
  }

  let section = '';
  let topPendingCount = 0;
  let topConfirmedCount = 0;
  for (const line of text.split('\n').map((item) => item.trim()).filter(Boolean)) {
    if (/^[🔥📰🎬🏷️🎮⚠️]/u.test(line)) {
      section = line;
      continue;
    }
    if (!/^(?:[①②③④⑤⑥⑦⑧⑨⑩]|\d{1,2}[.、])/.test(line) || /暂无可靠数据/.test(line)) continue;

    const sourceMatch = line.match(/\[来源\]\((https?:\/\/[^)\s]+)\)/);
    if (!sourceMatch) {
      violations.push(`条目缺少来源：${line.slice(0, 40)}`);
      continue;
    }
    const quality = classifySourceUrl(sourceMatch[1]);
    if (quality.level === 'homepage' || quality.level === 'invalid') {
      violations.push(`来源不是具体文章或话题页：${sourceMatch[1]}`);
    }

    if (line.includes('[已证实]')) {
      if (isDiscoverySourceUrl(sourceMatch[1])) {
        violations.push(`发现型来源不能支撑“已证实”：${sourceMatch[1]}`);
      }
      if (section.startsWith('🔥')) topConfirmedCount += 1;
    }

    if (line.includes('[热议待核]')) {
      const claim = line.split(/｜建议切角[:：]/)[0];
      if (!/(网传|讨论中|待确认|待核实|热榜线索|据.+线索|尚待|疑似|相关讨论|有消息称|计划|拟于|将于|预计|预告|页面显示|线索显示)/.test(claim)) {
        violations.push(`“热议待核”仍使用肯定陈述：${line.slice(0, 55)}`);
      }
      if (/\d+(?:\.\d+)?\s*(?:%|亿元|万元|万斤|级地震|岁|亿|万|票房)/.test(claim)) {
        violations.push(`待核条目包含未经核验的精确敏感数字：${line.slice(0, 55)}`);
      }
      if (section.startsWith('🔥')) topPendingCount += 1;
    }

    const sensitive = /(地震|灾害|灾情|洪水|暴雨|台风|火灾|山火|海啸|死亡|去世|疾病|患癌|未成年人|儿童|伤亡|事故|犯罪|自杀|失踪)/.test(line);
    const angle = line.split(/建议切角[:：]/)[1] || '';
    const explicitlyNonCommercial = /(不做|禁止|避免|不建议).{0,8}(商业)?(借势|营销|植入|转化|卖货)/.test(angle);
    if (sensitive && !explicitlyNonCommercial && /(品牌|营销|借势|产品|联名|植入|转化|卖货|流量)/.test(angle)) {
      violations.push(`敏感事件被用于商业借势：${line.slice(0, 55)}`);
    }
  }

  if (topPendingCount > 1 || (topPendingCount > 0 && topConfirmedCount === 0)) {
    violations.push('“今日最值得追”必须至少有一条已核验内容，且待核内容最多一条');
  }

  if (violations.length) {
    throw new Error(`自媒体安全校验失败：${violations.join('；')}`);
  }
}

export function sanitizeSelfMediaReportSafety(report) {
  const lines = String(report || '').split('\n');
  const sanitized = [];
  let section = '';

  for (const originalLine of lines) {
    let line = originalLine.trim();
    if (/^[🔥📰🎬🏷️🎮⚠️]/u.test(line)) {
      section = line;
      sanitized.push(line);
      continue;
    }
    if (!/^(?:[①②③④⑤⑥⑦⑧⑨⑩]|\d{1,2}[.、])/.test(line) || /暂无可靠数据/.test(line)) {
      sanitized.push(originalLine);
      continue;
    }

    const sourceMatch = line.match(/\[来源\]\((https?:\/\/[^)\s]+)\)/);
    if (!sourceMatch) continue;
    const quality = classifySourceUrl(sourceMatch[1]);
    if (quality.level === 'homepage' || quality.level === 'invalid') continue;

    if (line.includes('[已证实]') && isDiscoverySourceUrl(sourceMatch[1])) {
      line = line.replace('[已证实]', '[热议待核]');
    }

    if (line.includes('[热议待核]')) {
      const suggestionIndex = line.search(/｜建议切角[:：]/);
      const sourceIndex = line.search(/｜\[来源\]\(/);
      const claimEnd = suggestionIndex >= 0 ? suggestionIndex : sourceIndex;
      const claim = claimEnd >= 0 ? line.slice(0, claimEnd) : line;
      const needsCaution = !/(网传|讨论中|待确认|待核实|热榜线索|据.+线索|尚待|疑似|相关讨论|有消息称|计划|拟于|将于|预计|预告|页面显示|线索显示)/.test(claim);
      const hasPreciseSensitiveNumber = /\d+(?:\.\d+)?\s*(?:%|亿元|万元|万斤|级地震|岁|亿|万|票房)/.test(claim);
      if (needsCaution || hasPreciseSensitiveNumber) {
        const prefixMatch = line.match(/^((?:[①②③④⑤⑥⑦⑧⑨⑩]|\d{1,2}[.、])\s*)【([^】]+)】\[热议待核\]/);
        if (prefixMatch) {
          const safeTitle = prefixMatch[2].replace(
            /\d+(?:\.\d+)?\s*(?:%|亿元|万元|万斤|级地震|岁|亿|万|票房)/g,
            '相关数据',
          );
          const suffix = suggestionIndex >= 0
            ? line.slice(suggestionIndex)
            : `｜建议切角：等待官方或权威媒体确认后再决定是否跟进。｜[来源](${sourceMatch[1]})`;
          line = `${prefixMatch[1]}【${safeTitle}】[热议待核] 热榜线索显示相关讨论升温，具体事实与数字待权威来源确认。${suffix}`;
        }
      }
    }

    const sensitive = /(地震|灾害|灾情|洪水|暴雨|台风|火灾|山火|海啸|死亡|去世|疾病|患癌|未成年人|儿童|伤亡|事故|犯罪|自杀|失踪)/.test(line);
    const angle = line.split(/建议切角[:：]/)[1] || '';
    const explicitlyNonCommercial = /(不做|禁止|避免|不建议).{0,8}(商业)?(借势|营销|植入|转化|卖货)/.test(angle);
    if (sensitive && !explicitlyNonCommercial && /(品牌|营销|借势|产品|联名|植入|转化|卖货|流量)/.test(angle)) {
      line = line.replace(
        /建议切角[:：][\s\S]*?(?=｜\[来源\]\()/,
        '建议切角：仅做公共信息与内容安全提示，不做商业借势。',
      );
    }
    sanitized.push(line);
  }

  return enforceSelfMediaSectionFallbacks(sanitized, section).join('\n');
}

function enforceSelfMediaSectionFallbacks(lines) {
  const sectionPattern = /^[🔥📰🎬🏷️🎮⚠️]/u;
  const output = [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    if (!sectionPattern.test(line) || line.startsWith('⚠️')) {
      output.push(line);
      index += 1;
      continue;
    }

    const block = [line];
    index += 1;
    while (index < lines.length && !sectionPattern.test(lines[index])) {
      block.push(lines[index]);
      index += 1;
    }
    const items = block.slice(1).filter((item) => /^(?:[①②③④⑤⑥⑦⑧⑨⑩]|\d{1,2}[.、])/.test(item));
    const nonItems = block.slice(1).filter((item) => !/^(?:[①②③④⑤⑥⑦⑧⑨⑩]|\d{1,2}[.、])/.test(item));

    let keptItems = items;
    if (line.startsWith('🔥')) {
      const confirmed = items.filter((item) => item.includes('[已证实]'));
      const pending = items.filter((item) => item.includes('[热议待核]'));
      keptItems = confirmed.length ? [...confirmed.slice(0, 2), ...pending.slice(0, 1)].slice(0, 2) : [];
    }
    output.push(line, ...nonItems.filter(Boolean));
    output.push(...(keptItems.length ? keptItems : ['① 暂无可靠数据']));
  }
  return output;
}

export async function mapWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const count = Math.max(1, Math.min(Number(concurrency) || 1, items.length || 1));

  await Promise.all(Array.from({ length: count }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  }));
  return results;
}

export async function withSingleFlight(map, key, action) {
  if (map.has(key)) return map.get(key);
  const promise = Promise.resolve().then(action).finally(() => map.delete(key));
  map.set(key, promise);
  return promise;
}

export class AsyncLimiter {
  constructor(maxConcurrent = 2) {
    this.maxConcurrent = Math.max(1, Number(maxConcurrent) || 1);
    this.active = 0;
    this.queue = [];
  }

  async run(action, { signal } = {}) {
    signal?.throwIfAborted();
    if (this.active >= this.maxConcurrent) {
      await new Promise((resolve, reject) => {
        const next = () => { signal?.removeEventListener('abort', abort); resolve(); };
        const abort = () => { this.queue = this.queue.filter(item => item !== next); reject(signal.reason); };
        this.queue.push(next);
        signal?.addEventListener('abort', abort, { once: true });
      });
    }
    this.active += 1;
    try {
      signal?.throwIfAborted();
      return await action();
    } finally {
      this.active -= 1;
      this.queue.shift()?.();
    }
  }
}
import { classifySourceUrl, isDiscoverySourceUrl } from './source-quality.js';
