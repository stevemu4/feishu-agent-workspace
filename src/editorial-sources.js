import fs from 'node:fs';
import path from 'node:path';
import { readPublicPage, htmlToText } from './article-evidence.js';
import { logEvent, taskSignal } from './runtime-control.js';
import { atomicJson } from './job-ledger.js';
const FOODAILY_INDEX_URL = 'https://www.foodaily.com/index.php/dailies';
const JINA_READER_PREFIX = 'https://r.jina.ai/';

export function parseFoodailyDailyIndex(markdown) {
  const text = String(markdown || '').split('\n').map(line => line.trim()).join('\n');
  const pattern = /^\[([^\]]*每日早报[^\]]*)\]\((https:\/\/www\.foodaily\.com\/index\.php\/dailies\/\d+)\)/gm;
  const matches = [...text.matchAll(pattern)];
  return matches.flatMap((match, index) => {
    const blockEnd = matches[index + 1]?.index ?? text.length;
    const block = text.slice(match.index + match[0].length, blockEnd);
    const dateMatch = block.match(/(20\d{2})\.(\d{2})\.(\d{2})/);
    if (!dateMatch) return [];
    return [{
      title: match[1],
      url: match[2],
      date: `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`,
    }];
  });
}

export function parseFoodailyDailyEntries(markdown) {
  const text = String(markdown || '').split('\n').map(line => line.trim()).join('\n');
  const pattern = /^\[(\d+)\.\s+([^\]]+)\]\((https:\/\/www\.foodaily\.com\/index\.php\/newsflashes\/\d+)\)/gm;
  const matches = [...text.matchAll(pattern)];
  return matches.map((match, index) => {
    const blockEnd = matches[index + 1]?.index ?? text.length;
    const rawBlock = text.slice(match.index + match[0].length, blockEnd);
    const originalUrl = rawBlock.match(/\[原文链接\]\((https?:\/\/[^)\s]+)\)/)?.[1] || '';
    const summary = rawBlock
      .replace(/^!\[[^\]]*\]\([^)]*\)$/gm, ' ')
      .replace(/\[原文链接\]\([^)]+\)/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 900);
    return {
      title: match[2],
      foodailyUrl: match[3],
      originalUrl,
      summary,
    };
  });
}

export async function collectFoodailyDailySeeds(targetDate, {
  fetchImpl,
  cacheDir,
  timeoutMs = 20000,
  lookbackDays = 3,
  maxPages = 4,
} = {}) {
  const file = cacheDir && path.join(cacheDir, `foodaily-${targetDate}.json`);
  let cached;
  if (file && fs.existsSync(file)) { try { cached = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {} }
  if (cached?.context && Date.now() - cached.fetchedAt < 3600000) return cached.context;
  try {
    const index = await fetchReaderText(FOODAILY_INDEX_URL, fetchImpl, timeoutMs);
    const startDate = offsetDate(targetDate, -lookbackDays);
    const pages = parseFoodailyDailyIndex(index)
      .filter((item) => item.date >= startDate && item.date <= targetDate)
      .slice(0, maxPages);
    if (!pages.length) throw new Error('Foodaily 未返回日期窗口内的索引');

    const results = await Promise.allSettled(pages.map(async (page) => {
      const markdown = await fetchReaderText(page.url, fetchImpl, timeoutMs);
      return {
        ...page,
        entries: parseFoodailyDailyEntries(markdown),
      };
    }));

    const blocks = results.flatMap((result) => {
      if (result.status !== 'fulfilled' || !result.value.entries.length) return [];
      const page = result.value;
      return [
        `【Foodaily 每日早报｜${page.date}】${page.title}`,
        `汇总页：${page.url}`,
        ...page.entries.map((entry, index) => [
          `${index + 1}. ${entry.title}`,
          `Foodaily 条目：${entry.foodailyUrl}`,
          entry.originalUrl ? `原始来源：${entry.originalUrl}` : '',
          `摘要：${entry.summary}`,
        ].filter(Boolean).join('\n')),
      ].join('\n');
    });
    if (!blocks.length) throw new Error('Foodaily 原文索引采集失败');
    const context = `垂直媒体编辑种子（仅作线索，由程序继续采集具体文章）：\n${blocks.join('\n\n')}`;
    if (file) atomicJson(file, { context, fetchedAt: Date.now() });
    return context;
  } catch (error) {
    taskSignal()?.throwIfAborted();
    logEvent('foodaily_failed', { error: error.message, cacheUsed: Boolean(cached?.context) });
    if (cached?.context) return cached.context;
    throw error;
  }
}

async function fetchReaderText(url, fetchImpl, timeoutMs) {
  if (!fetchImpl) {
    try {
      const direct = await readPublicPage(url, { timeoutMs: Math.min(timeoutMs, 10000) });
      const text = htmlToText(direct.text, { links: true }).replace(/\]\(\//g, '](https://www.foodaily.com/');
      if (text.includes('每日早报') && /\]\(https:\/\/www\.foodaily\.com\//.test(text)) return text;
    } catch (error) { logEvent('foodaily_direct_failed', { error: error.message }); }
    return (await readPublicPage(`${JINA_READER_PREFIX}${url}`, { timeoutMs })).text;
  }
  const response = await fetchImpl(`${JINA_READER_PREFIX}${url}`, {
    headers: { Accept: 'text/plain' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Jina Reader returned HTTP ${response.status}`);
  return response.text();
}

function offsetDate(dateString, days) {
  const date = new Date(`${dateString}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
