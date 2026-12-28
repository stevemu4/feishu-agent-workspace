import {officialContext} from './official-product.js';
import {contentWritesAllowed,withoutContentWrites} from './content-context.js';
import { publishableUrl } from './public-url.js';
export { publishableUrl } from './public-url.js';
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { atomicJson, shiftDate } from './job-ledger.js';
import { taskSignal, logEvent, ServiceError } from './runtime-control.js';
import { classifySourceUrl } from './source-quality.js';

export function isPublicAddress(address) {
  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && [18, 19].includes(b)));
  }
  if (!net.isIPv6(address)) return false;
  // Only global unicast, reject mapped IPv4 and local/special ranges.
  return /^[23][0-9a-f]{3}:/i.test(address) && !/^2001:db8:/i.test(address);
}

export function assertPublicUrl(value) {
  const url = new URL(value);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (url.protocol !== 'https:' || (url.port && url.port !== '443') || url.username || url.password || host === 'localhost' || host.endsWith('.local') || (net.isIP(host) && !isPublicAddress(host))) throw new Error('拒绝非公开 HTTPS 来源');
  return url;
}

// Some local TUN proxies return RFC2544 fake-IP addresses. This opt-in only
// accepts their synthetic range for known public publishers, never arbitrary
// hosts, loopback, private networks, or user-controlled DNS names.
const PUBLIC_PUBLISHERS = ['foodaily.com','r.jina.ai','sina.com.cn','sina.cn','ebrun.com','36kr.com','jiemian.com','bjnews.com.cn','yicai.com','huxiu.com','stcn.com','thepaper.cn','news.cn','xinhuanet.com','people.com.cn','cctv.com','21jingji.com','sfccn.com','foodtalks.cn','fbif.com','morketing.com','tmtpost.com','nbd.com.cn','eastmoney.com','cnstock.com','guancha.cn','chinanews.com.cn','ifeng.com','qq.com','163.com','investing.com','hkexnews.hk','sse.com.cn','szse.cn'];
export function isPermittedDns(address, hostname, trustProxyDns = process.env.ARTICLE_TRUST_PROXY_DNS === '1') {
  return isPublicAddress(address) || (trustProxyDns && /^198\.(18|19)\./.test(address) && PUBLIC_PUBLISHERS.some(d => hostname === d || hostname.endsWith(`.${d}`)));
}

export async function readPublicPage(value, { timeoutMs = 12000, maxBytes = 2_000_000, signal = taskSignal(), redirects = 0 } = {}) {
  const url = assertPublicUrl(value);
  if (redirects > 4) throw new Error('来源重定向过多');
  const boundedSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)].filter(Boolean));
  return new Promise((resolve, reject) => {
    const request = https.get(url, {
      signal: boundedSignal,
      headers: { 'User-Agent': 'Mozilla/5.0 ConsumerDaily/1.0', Accept: 'text/html,text/plain,application/json', 'Accept-Encoding': 'identity' },
      // Validate and pin the address actually used by the socket, including redirects.
      lookup(hostname, options, callback) {
        dns.lookup(hostname, { all: true }, (error, addresses) => {
          if (error) return callback(error);
          if (!addresses.length || addresses.some(a => !isPermittedDns(a.address, hostname))) return callback(new Error('拒绝非公网 DNS 地址'));
          callback(null, options?.all ? addresses : addresses[0].address, addresses[0].family);
        });
      },
    }, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        response.resume();
        readPublicPage(new URL(response.headers.location, url).href, { timeoutMs, maxBytes, signal: boundedSignal, redirects: redirects + 1 }).then(resolve, reject);
        return;
      }
      if (response.statusCode !== 200) { response.resume(); reject(new ServiceError('article', `原文 HTTP ${response.statusCode}`, { status: response.statusCode })); return; }
      let size = 0; const chunks = [];
      response.on('data', chunk => {
        size += chunk.length;
        if (size > maxBytes) response.destroy(new Error('原文超过大小上限'));
        else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => resolve({ text: decodeBody(Buffer.concat(chunks), response.headers['content-type']), url: url.href }));
    });
    request.on('error', reject);
  });
}

// Many Chinese publishers still serve GBK/GB2312. Decoding those bytes as UTF-8
// produced mojibake that still passed the length/title/date gate (dates in
// <meta> are ASCII), was cached for 7 days and blocked the jina fallback.
export function detectCharset(buffer, contentType = '') {
  const fromHeader = String(contentType).match(/charset\s*=\s*["']?([\w-]+)/i)?.[1];
  const head = buffer.subarray(0, 4096).toString('latin1');
  const fromMeta = head.match(/<meta[^>]+charset\s*=\s*["']?([\w-]+)/i)?.[1];
  const label = String(fromHeader || fromMeta || 'utf-8').toLowerCase();
  return /^(gb2312|gbk|gb18030|x-gbk|cp936)$/.test(label) ? 'gb18030' : label;
}
export function decodeBody(buffer, contentType = '') {
  const charset = detectCharset(buffer, contentType);
  try { return new TextDecoder(charset).decode(buffer); } catch { return buffer.toString('utf8'); }
}
export function looksGarbled(text) {
  const sample = String(text || '').slice(0, 4000);
  if (!sample) return false;
  const bad = (sample.match(/\uFFFD/g) || []).length;
  return bad >= 5 && bad / sample.length > 0.02;
}
export function decodeText(value) {
  return String(value || '').replace(/&#(x[\da-f]+|\d+);/gi, (_, n) => { const c = n[0].toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : Number(n); return c <= 0x10ffff ? String.fromCodePoint(c) : ''; })
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}
export function htmlToText(html, { links = false } = {}) {
  let text = String(html).replace(/<(script|style|nav|footer|header)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  if (links) text = text.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, url, title) => `[${htmlToText(title)}](${decodeText(url)})`);
  return decodeText(text.replace(/<\/(?:p|div|h[1-6]|li|section|article)>|<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, ' ')).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}
function validDate(text) {
  const m = String(text || '').match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (!m) return '';
  const date = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  try { return new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date ? date : ''; } catch { return ''; }
}
function isSinaPost(url) {
  const {hostname,pathname} = new URL(url);
  return ['sina.cn','www.sina.cn'].includes(hostname) && /^\/news\/detail\/\d+\.html$/.test(pathname);
}
export function parseArticle(raw, url, capturedAt = Date.now()) {
  const html = /<(?:html|article|meta|div)\b/i.test(raw);
  let title = '', publishedAt = '', body = '';
  const sinaPost = isSinaPost(url);
  let officialAccount = '';
  if (html) {
    if (sinaPost) {
      const byline = raw.match(/<div class="user-info">([\s\S]*?)<article\b/i)?.[1] || '';
      if (byline.includes('verified-badge blue-v') && byline.includes('微博认证：')) {
        officialAccount = htmlToText(byline.match(/class="username">\s*<span>([^<]{1,60})<\/span>/)?.[1] || '');
      }
    }
    if (new URL(url).hostname.endsWith('foodaily.com') && /\/newsflashes\/\d+/.test(url)) {
      title = htmlToText(raw.match(/<div class="title">([\s\S]*?)<\/div>/)?.[1] || '');
      body = htmlToText(raw.match(/<div class="message">\s*<pre>([\s\S]*?)<\/pre>/)?.[1] || '');
      const month = raw.match(/class="month">(\d{1,2})月/)?.[1];
      const day = raw.match(/class="day">(\d{1,2})</)?.[1];
      const time = htmlToText(raw.match(/<div class="time">([\s\S]*?)<\/div>/)?.[1] || '');
      publishedAt = validDate(time);
      const days = time.match(/^(\d+)天前/)?.[1];
      if (!publishedAt && days !== undefined) {
        const date = new Date(capturedAt + 8 * 3600000 - Number(days) * 86400000).toISOString().slice(0, 10);
        if (Number(date.slice(5, 7)) === Number(month) && Number(date.slice(8)) === Number(day)) publishedAt = date;
      }
    }
    const scripts = [...raw.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
    for (const script of scripts) {
      try {
        const root = JSON.parse(script[1]);
        const rows = Array.isArray(root) ? root : root['@graph'] || [root];
        for (const item of rows) if (/Article|NewsArticle|Report/i.test(String(item['@type']))) {
          title ||= item.headline || ''; publishedAt ||= validDate(item.datePublished); body ||= item.articleBody || '';
        }
      } catch { /* malformed structured metadata is not evidence */ }
    }
    for (const match of raw.matchAll(/<meta\b[^>]*>/gi)) {
      const attrs = Object.fromEntries([...match[0].matchAll(/([\w:-]+)=["']([^"']*)["']/g)].map(m => [m[1].toLowerCase(), m[2]]));
      if (/^(article:published_time|published_time|datepublished|publishdate|pubdate|publish_time|date)$/i.test(attrs.property || attrs.name || '')) publishedAt ||= validDate(attrs.content);
      if ((attrs.property || attrs.name) === 'og:title') title ||= decodeText(attrs.content);
    }
    title ||= htmlToText(raw.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
    const article = raw.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1] || raw.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1];
    body ||= htmlToText(article || raw);
  } else {
    title = raw.match(/^Title:\s*(.+)$/m)?.[1] || raw.match(/^#\s+(.+)$/m)?.[1] || '';
    publishedAt = validDate(raw.match(/^(?:Published Time|发布时间|发布日期)[:：]\s*(.+)$/m)?.[1]);
    body = raw.split('Markdown Content:').pop().replace(/!\[[^\]]*\]\([^)]+\)/g, '').replace(/\[([^\]]*)\]\([^)]+\)/g, '$1');
  }
  // Publication time must come from the retrieved page, not a search snippet.
  // Prefer a timestamp beside the title; do not scan the whole article for arbitrary dates.
  if (!publishedAt) {
    const head = body.slice(0, 1800);
    const nearTitle = title && head.includes(title) ? head.slice(head.indexOf(title) + title.length, head.indexOf(title) + title.length + 300) : head.slice(0, 300);
    publishedAt = validDate(nearTitle.match(/(?:发布时间|发布日期|发布|(?:^|\n)\s*(?:时间|日期))[^\d]{0,8}(20\d{2}[-/.年]\d{1,2}[-/.月]\d{1,2})/)?.[1] || nearTitle.match(/(20\d{2}[-/.年]\d{1,2}[-/.月]\d{1,2})[日\sT]+\d{1,2}:\d{2}/)?.[1] || nearTitle.match(/^(?:出处|来源)[:：][^\n]{0,120}?(20\d{2}[-/.]\d{1,2}[-/.]\d{1,2})\s*$/m)?.[1]);
  }
  // Preserve paragraph boundaries on retrieved Markdown pages. Joining headings,
  // promo mechanics and product descriptions destroys otherwise quotable facts.
  const readableBody = html && !sinaPost ? body.replace(/\s+/g, ' ') : body.replace(/\*\*/g,'').replace(/[^\S\n]+/g,' ').replace(/ *\n+ */g,'\n');
  // A dated product card can substantiate that particular event, never the publication
  // date or the other offers on the same page. Require the product, brand credit,
  // launch language and a single explicit full date in the same bounded section.
  if (!publishedAt && !html && new URL(url).hostname === 'mp.weixin.qq.com') {
    const lines = readableBody.split('\n');
    for (let i=0; i<lines.length; i++) {
      const heading = lines[i].trim();
      const name = heading.match(/^(喜茶|霸王茶姬|古茗|茶百道)([\p{Script=Han}A-Za-z0-9·]{2,18}?)(?:限时)?(?:买一送一|回归|返场|上新)$/u);
      if (!name) continue;
      const section = lines.slice(i,i+18).join('\n').split(/\n(?=.{0,12}(?:活动入口|对话框回复))/)[0];
      const credit = section.indexOf('图源：'+name[1]);
      if (credit<0) continue;
      const card = section.slice(0,credit);
      const date = card.match(/活动时间\s*[:：]\s*(20\d{2}年\d{1,2}月\d{1,2}日)(?=\s*(?:\n|$))/);
      if (!date || !validDate(date[1]) || !/回归|返场|重新上架|正式上新/.test(card)
          || !card.includes('「'+name[2]) || !card.slice(heading.length).includes(name[1])
          || (card.match(/活动时间/g)||[]).length !== 1) continue;
      return {url,title:heading,publishedAt:'',verifiedEventDate:validDate(date[1]),body:card.trim()};
    }
  }
  return { ...(officialAccount ? {officialAccount} : {}), url, title: String(title).slice(0, 200), publishedAt, body: readableBody.trim().slice(0, 16000) };
}

export async function fetchArticle(url, { cacheDir, read = readPublicPage, fallbackRead, refresh = false } = {}) {
  assertPublicUrl(url);
  const key = createHash('sha256').update(url).digest('hex');
  const file = cacheDir && path.join(cacheDir, `${key}.json`);
  if (file && !refresh && fs.existsSync(file)) {
    try { const cached = JSON.parse(fs.readFileSync(file, 'utf8')); if (cached.schema === (isSinaPost(url) ? 4 : 3) && Date.now() - cached.fetchedAt < 7 * 86400000) return cached; } catch { /* refetch */ }
  }
  const errors = [];
  for (const reader of ['direct', 'jina', ...(fallbackRead ? ['deepseek'] : [])]) {
    taskSignal()?.throwIfAborted();
    try {
      const response = reader === 'deepseek' ? await fallbackRead(url) : await read(reader === 'direct' ? url : `https://r.jina.ai/${url}`);
      const article = parseArticle(response.text, reader === 'direct' ? response.url : url);
      if (!['article', 'authoritative'].includes(classifySourceUrl(article.url).level)) throw new Error('重定向后不是文章');
      if ((article.body.length < 120 && !officialContext(article)) || !article.title || !(article.publishedAt || article.verifiedEventDate) || /验证您是人类|Access Denied|Just a moment|验证码|请完成安全验证/i.test(article.title)) throw new Error('原文或发布日期不可核验');
      if (looksGarbled(article.title) || looksGarbled(article.body)) throw new Error('原文编码无法识别');
      const evidence = { schema: isSinaPost(url) ? 4 : 3, ...article, url: publishableUrl(article.url), reader, fetchedAt: Date.now() };
      if (file && contentWritesAllowed()) atomicJson(file, evidence);
      return evidence;
    } catch (error) { errors.push(error.message); }
  }
  throw new ServiceError('article', `原文读取失败：${errors.join('；')}`);
}

export function candidateUrls(context, { prioritizeFoodaily = true } = {}) {
  const matches = [...String(context).matchAll(/^(?:URL|Foodaily 条目|原始来源)：(https?:\/\/\S+)$/gm)];
  const rows = matches.map(m => ({ url: m[1], score: /茶饮|咖啡|瑞幸|星巴克|古茗|蜜雪|喜茶|茶姬/.test(String(context).slice(Math.max(0, m.index - 220), m.index)) ? 2 : 0 }));
  if (prioritizeFoodaily) rows.sort((a, b) => b.score - a.score);
  const unique = [...new Set(rows.map(r => r.url.replace(/^http:/, 'https:')))].filter(url => ['article', 'authoritative'].includes(classifySourceUrl(url).level));
  if (!prioritizeFoodaily) return unique;
  const foodaily = unique.filter(u => /foodaily.com\/(?:index.php\/)?newsflashes\//.test(u));
  const other = unique.filter(u => !foodaily.includes(u));
  const result = [];
  while (foodaily.length || other.length) result.push(...foodaily.splice(0, 3), ...other.splice(0, 1));
  return result;
}

export async function collectEvidence(context, targetDate, { cacheDir, fetchArticleImpl = fetchArticle, maxArticles = 32, prioritizeFoodaily = true, startDate = shiftDate(targetDate, -3), allowEmpty = false, refresh = false, trace = () => {} } = {}) {
  const allUrls = candidateUrls(context, { prioritizeFoodaily });
  const urls = allUrls.slice(0, maxArticles);
  for (const url of allUrls.slice(maxArticles)) trace('article',{url,status:'article_budget'});
  const evidence = [], errors = [];
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(4, urls.length) }, async () => {
    while (cursor < urls.length) {
      taskSignal()?.throwIfAborted();
      const url = urls[cursor++];
      try {
        const article = await fetchArticleImpl(url, { cacheDir, refresh });
        const date = article.publishedAt || article.verifiedEventDate;
        if (!date || date < startDate || date > targetDate) { trace('article',{url,status:'out_of_window',publishedAt:article.publishedAt}); logEvent('article_out_of_window', { host: new URL(url).hostname, publishedAt: article.publishedAt }); continue; }
        if (evidence.some(e => e.url === article.url || e.title === article.title)) {
          trace('article',{url,status:'duplicate_article'}); continue;
        }
        evidence.push({ ...article, id: `E${createHash('sha256').update(article.url).digest('hex').slice(0, 10)}` });
        trace('article',{url,sourceId:evidence.at(-1).id,title:article.title,status:'verified'});
      } catch (error) {
        trace('article',{url,status:'read_failed',reason:error.message.slice(0,350)});
        errors.push({ host: new URL(url).hostname, error: error.message });
      }
    }
  }));
  evidence.sort((a, b) => (b.publishedAt || b.verifiedEventDate).localeCompare(a.publishedAt || a.verifiedEventDate) || a.id.localeCompare(b.id));
  logEvent('evidence_collected', { candidates: urls.length, articles: evidence.length, rejected: errors });
  if (!evidence.length && !allowEmpty) throw new ServiceError('evidence', '没有取得可核验原文，等待来源恢复后重试');
  return evidence;
}
