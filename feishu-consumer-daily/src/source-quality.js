const DISCOVERY_DOMAINS = [
  'baidu.com',
  'weibo.com',
  'bilibili.com',
  'taptap.cn',
  'socialbeta.com',
  'youtube.com',
  'youtu.be',
  'reddit.com',
  'wikipedia.org',
];

const AUTHORITATIVE_DOMAINS = [
  'gov.cn',
  'news.cn',
  'xinhuanet.com',
  'people.com.cn',
  'cctv.com',
  '央视网.cn',
  'thepaper.cn',
];

export function classifySourceUrl(value) {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const isBroadHomepage = pathname === '/'
      || /\/(?:newest|latest|search|tags?|category|categories|channel|topics?|dailies|news|index(?:\.php|\.html)?)$/i.test(pathname)
      || /\/(?:tags?|category|categories|channel|search)\//i.test(pathname)
      || ['q', 'query', 'keyword', 'search'].some(key => url.searchParams.has(key));
    if (isBroadHomepage) return { level: 'homepage', score: 0, label: '宽泛首页' };
    if (matchesDomain(hostname, AUTHORITATIVE_DOMAINS)) {
      return { level: 'authoritative', score: 3, label: '权威/政府媒体' };
    }
    if (matchesDomain(hostname, DISCOVERY_DOMAINS)) {
      return { level: 'discovery', score: 1, label: '热度/垂直线索' };
    }
    return { level: 'article', score: 2, label: '可追溯文章' };
  } catch {
    return { level: 'invalid', score: -1, label: '无效链接' };
  }
}

export function prioritizeSearchResults(items) {
  return [...items].sort((a, b) => {
    const quality = classifySourceUrl(b.url).score - classifySourceUrl(a.url).score;
    if (quality !== 0) return quality;
    if (a.dateSignal !== b.dateSignal) return a.dateSignal === '强' ? -1 : 1;
    return 0;
  });
}

export function filterDailySearchResults(items) {
  return prioritizeSearchResults(items).filter((item) => {
    const quality = classifySourceUrl(item.url);
    return item.dateSignal === '强' && ['article', 'authoritative'].includes(quality.level);
  });
}

export function isDiscoverySourceUrl(url) {
  return classifySourceUrl(url).level === 'discovery';
}

function matchesDomain(hostname, domains) {
  return domains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
}
