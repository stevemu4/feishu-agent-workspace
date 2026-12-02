import { taskFetch as fetch, taskSignal } from './runtime-control.js';
const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126 Safari/537.36',
  Accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
};

const DAILY_HOT_ROUTES = [
  { route: 'weibo', label: '微博', categoryHint: '时事/娱乐/综合' },
  { route: 'douyin', label: '抖音', categoryHint: '娱乐/社会/综合' },
  { route: 'zhihu', label: '知乎', categoryHint: '时事/社会/综合' },
  { route: 'thepaper', label: '澎湃新闻', categoryHint: '时事/社会' },
  { route: '36kr', label: '36氪', categoryHint: '品牌/商业/科技' },
  { route: 'qq-news', label: '腾讯新闻', categoryHint: '时事/综合' },
  { route: 'ngabbs', label: 'NGA', categoryHint: '游戏/IP' },
  { route: 'lol', label: '英雄联盟', categoryHint: '游戏/IP' },
  { route: 'genshin', label: '原神', categoryHint: '游戏/IP' },
  { route: 'starrail', label: '崩坏：星穹铁道', categoryHint: '游戏/IP' },
];

export async function collectPublicHotSignals(options = {}) {
  const limitPerSource = Number(options.limitPerSource || 10);
  const weiboCookie = String(options.weiboCookie || '').trim();
  const dailyHotApiBaseUrl = normalizeDailyHotApiBaseUrl(options.dailyHotApiBaseUrl);
  const tasks = [
    ['百度热搜', () => fetchBaiduHot(limitPerSource)],
    ['B站热门', () => fetchBilibiliPopular(limitPerSource)],
    ['TapTap热门', () => fetchTapTapHot(limitPerSource)],
    ['SocialBeta', () => fetchSocialBetaLatest(limitPerSource)],
  ];
  if (weiboCookie) {
    tasks.unshift(['微博热搜', () => fetchWeiboHot(weiboCookie, limitPerSource)]);
  }
  if (dailyHotApiBaseUrl) {
    const dailyHotLimit = Math.min(limitPerSource, 5);
    tasks.push(...DAILY_HOT_ROUTES.map((config) => [
      `DailyHot/${config.label}`,
      () => fetchDailyHotRoute(dailyHotApiBaseUrl, config, dailyHotLimit),
    ]));
  }

  const settled = await Promise.all(tasks.map(async ([source, task]) => {
    try {
      return { source, items: await task(), error: '' };
    } catch (error) {
      return { source, items: [], error: String(error?.message || error) };
    }
  }));

  return {
    items: settled.flatMap((result) => result.items),
    status: settled.map((result) => ({
      source: result.source,
      count: result.items.length,
      ok: result.items.length > 0,
      error: result.error,
    })),
  };
}

export async function fetchDailyHotRoute(baseUrl, config, limit = 5) {
  const routeUrl = new URL(config.route, `${baseUrl}/`);
  routeUrl.searchParams.set('limit', String(Math.min(Math.max(Number(limit) || 5, 1), 50)));
  const payload = await fetchJson(routeUrl.toString());
  return parseDailyHotRoute(payload, config);
}

export function parseDailyHotRoute(payload, config = {}) {
  if (payload?.code !== 200 || !Array.isArray(payload?.data)) return [];
  const sourceTitle = cleanText(payload.title || config.label || config.route || '未知来源');
  return payload.data
    .filter((item) => item?.title && (item?.url || item?.mobileUrl))
    .map((item, index) => ({
      source: `DailyHot/${sourceTitle}`,
      categoryHint: config.categoryHint || '综合',
      rank: index + 1,
      title: cleanText(item.title),
      url: item.url || item.mobileUrl,
      summary: cleanText(item.desc || '').slice(0, 300),
      heat: parseHeat(item.hot),
    }));
}

export async function fetchBaiduHot(limit = 10) {
  const html = await fetchText('https://top.baidu.com/board?tab=realtime');
  return parseBaiduHot(html).slice(0, limit);
}

export function parseBaiduHot(html) {
  const match = String(html || '').match(/<!--s-data:(\{[\s\S]*?\})-->/);
  if (!match) return [];
  const payload = JSON.parse(match[1]);
  const content = (payload?.data?.cards || [])
    .flatMap((card) => Array.isArray(card?.content) ? card.content : []);
  return content
    .filter((item) => item?.word && (item?.url || item?.rawUrl))
    .map((item, index) => ({
      source: '百度热搜',
      categoryHint: '时事/综合',
      rank: Number(item.index ?? index) + 1,
      title: cleanText(item.word),
      url: item.url || item.rawUrl,
      summary: cleanText(item.desc || ''),
      heat: Number(item.hotScore || 0),
    }));
}

export async function fetchBilibiliPopular(limit = 10) {
  const response = await fetchJson(`https://api.bilibili.com/x/web-interface/popular?ps=${Math.min(limit, 20)}&pn=1`, {
    headers: {
      ...DEFAULT_HEADERS,
      Referer: 'https://www.bilibili.com/',
    },
  });
  return parseBilibiliPopular(response).slice(0, limit);
}

export function parseBilibiliPopular(payload) {
  if (payload?.code !== 0 || !Array.isArray(payload?.data?.list)) return [];
  return payload.data.list
    .filter((item) => item?.title && item?.bvid)
    .map((item, index) => ({
      source: 'B站热门',
      categoryHint: '娱乐/游戏/IP',
      rank: index + 1,
      title: cleanText(item.title),
      url: `https://www.bilibili.com/video/${item.bvid}`,
      summary: cleanText(item.desc || '').slice(0, 300),
      heat: Number(item?.stat?.view || 0),
      engagement: Number(item?.stat?.like || 0) + Number(item?.stat?.reply || 0),
    }));
}

export async function fetchTapTapHot(limit = 10) {
  const html = await fetchText('https://www.taptap.cn/top/download');
  return parseTapTapHot(html).slice(0, limit);
}

export function parseTapTapHot(html) {
  const scripts = [...String(html || '').matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const script of scripts) {
    try {
      const payload = JSON.parse(decodeHtml(script[1]));
      if (payload?.['@type'] !== 'ItemList' || !Array.isArray(payload?.itemListElement)) continue;
      return payload.itemListElement
        .filter((item) => item?.name && item?.url)
        .map((item, index) => ({
          source: 'TapTap热门',
          categoryHint: '游戏/IP',
          rank: Number(item.position || index + 1),
          title: cleanText(item.name),
          url: item.url,
          summary: 'TapTap热门榜候选',
          heat: 0,
        }));
    } catch {
      // Continue to the next JSON-LD block.
    }
  }
  return [];
}

export async function fetchSocialBetaLatest(limit = 10) {
  const html = await fetchText('https://socialbeta.com/');
  return parseSocialBetaLatest(html).slice(0, limit);
}

export function parseSocialBetaLatest(html) {
  const matches = [...String(html || '').matchAll(
    /<div\s+class=["']tit["']>\s*<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>\s*<\/div>/gi,
  )];
  const seen = new Set();
  const items = [];
  for (const match of matches) {
    const title = cleanText(match[2]);
    const url = new URL(match[1], 'https://socialbeta.com/').toString();
    if (!title || seen.has(url)) continue;
    seen.add(url);
    items.push({
      source: 'SocialBeta',
      categoryHint: '品牌/营销',
      rank: items.length + 1,
      title,
      url,
      summary: '品牌营销快讯候选',
      heat: 0,
    });
  }
  return items;
}

export async function fetchWeiboHot(cookie, limit = 10) {
  if (!cookie) return [];
  const payload = await fetchJson('https://weibo.com/ajax/side/hotSearch', {
    headers: {
      ...DEFAULT_HEADERS,
      Cookie: cookie,
      Referer: 'https://weibo.com/',
    },
  });
  return parseWeiboHot(payload).slice(0, limit);
}

export function parseWeiboHot(payload) {
  const list = payload?.data?.realtime;
  if (!Array.isArray(list)) return [];
  return list
    .filter((item) => (item?.word || item?.note) && !item?.is_ad)
    .map((item, index) => {
      const title = cleanText(item.word || item.note);
      return {
        source: '微博热搜',
        categoryHint: item.category || '时事/娱乐/综合',
        rank: index + 1,
        title,
        url: `https://s.weibo.com/weibo?q=${encodeURIComponent(`#${title}#`)}`,
        summary: cleanText(item.word_scheme || ''),
        heat: Number(item.num || item.raw_hot || 0),
      };
    });
}

async function fetchText(url, options = {}) {
  const response = await fetchWithRetry(url, options);
  const text = await response.text();
  if (text.length > 5_000_000) {
    throw new Error(`页面过大，已拒绝处理：${new URL(url).hostname}`);
  }
  return text;
}

async function fetchJson(url, options = {}) {
  const response = await fetchWithRetry(url, options);
  return response.json();
}

async function fetchWithRetry(url, options = {}) {
  let lastError;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const response = await fetch(url, {
        ...options,
        headers: { ...DEFAULT_HEADERS, ...(options.headers || {}) },
        signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) throw new Error(`${new URL(url).hostname} 返回 HTTP ${response.status}`);
      return response;
    } catch (error) {
      taskSignal()?.throwIfAborted();
      lastError = error;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw lastError;
}

function cleanText(value) {
  return decodeHtml(String(value || '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeHtml(value) {
  return String(value || '')
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}

function normalizeDailyHotApiBaseUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const url = new URL(text);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('DAILY_HOT_API_BASE_URL 只允许使用本机 HTTP 地址');
  }
  return url.toString().replace(/\/+$/, '');
}

function parseHeat(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const normalized = String(value || '').replace(/[^\d.]/g, '');
  return normalized ? Number(normalized) : 0;
}
