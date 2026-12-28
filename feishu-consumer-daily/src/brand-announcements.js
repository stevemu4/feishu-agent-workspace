import {datedProductLead} from './official-product.js';
import {withoutTopics} from './news-facts.js';
import {htmlToText, readPublicPage} from './article-evidence.js';
import {beijingDate, shiftDate} from './job-ledger.js';
import {sourceMatches} from './preferences.js';
import {mapWithConcurrency} from './safety.js';
import {brandAccounts} from './brand-accounts.js';

const launch = /联名|联动|合作款|回来了|回来啦|上新|新品|回归|返场|新上市|新口味|新系列|季节限定/;
const sale = /上新|开售|发售|上市|上架|首发|门店.{0,6}上线/;
const dateInPost = /\d{1,2}\s*[月./]\s*\d{1,2}/;

async function readProfile(feed, read, signal) {
  try {
    return await read(feed, {signal, timeoutMs:10000});
  } catch (error) {
    signal?.throwIfAborted();
    if (!/Timeout|AbortError|超时|timed? ?out|reset|ECONNRESET|socket hang up|HTTP 50[234]/i.test(error.name+' '+error.message+' '+error.code)) throw error;
    return read(feed, {signal, timeoutMs:12000});
  }
}

function datedPosts(html, profile, startDate, endDate, excluded) {
  const rows = new Map();
  for (const match of html.matchAll(/<a\s+class="post-link"\s+href="(\/news\/detail\/\d+\.html)">\s*<article\b[^>]*>([\s\S]*?)<\/article>/g)) {
    const [,path,card] = match;
    const author = htmlToText(card.match(/class="uname">([^<]+)</)?.[1] || '');
    const publishedAt = card.match(/class="time">(\d{4}-\d{2}-\d{2}) /)?.[1];
    if (author !== profile.account || !publishedAt || publishedAt < startDate || publishedAt > endDate) continue;
    const snippet = withoutTopics(htmlToText(card.match(/class="post-text">([\s\S]*?)<\/div>/)?.[1] || '')).trim();
    if (!launch.test(snippet) && !datedProductLead(snippet)) continue;
    if (profile.productNames && !profile.productNames.some(name => snippet.toLowerCase().includes(name.toLowerCase()))) continue;
    const url = new URL(path,'https://sina.cn').href;
    if (excluded.has(url)) continue;
    // Prefer a concrete announcement over a giveaway that just repeats the campaign hashtag.
    const score = Number(sale.test(snippet)) + Number(dateInPost.test(snippet)) + Number(/联名|联动/.test(snippet) && /新品|新款|新口味/.test(snippet));
    rows.set(url,{title:snippet.slice(0,120), category:'tea', url, publishedAt, score});
  }
  return [...rows.values()].sort(comparePosts).slice(0,6);
}

function comparePosts(a,b) {
  return b.publishedAt.localeCompare(a.publishedAt) || b.score-a.score;
}

export async function brandAnnouncements(date, {startDate, preferences, excludeUrls, signal, trace, read = readPublicPage, today = beijingDate(), accounts = brandAccounts}) {
  if (date < shiftDate(today,-7) || sourceMatches('https://www.sina.cn',preferences.blockedSources)) return [];
  const excluded = new Set(excludeUrls);
  const groups = await mapWithConcurrency(accounts,4,async profile => {
    signal?.throwIfAborted();
    const feed = 'https://www.sina.cn/media/'+profile.uid;
    try {
      const {text} = await readProfile(feed,read,signal);
      const header = text.match(/<div class="profile">([\s\S]*?)<div class="feed">/)?.[1] || '';
      const name = htmlToText(header.match(/<span class="name">([^<]+)</)?.[1] || '');
      if (name !== profile.account || !header.includes('class="verify blue-v"')) {
        trace('official_feed',{brand:profile.brand,url:feed,status:'unverified_profile'});
        return [];
      }
      const posts = datedPosts(text,profile,startDate,date,excluded);
      trace('official_feed',{brand:profile.brand,url:feed,candidates:posts.map(p=>p.url)});
      return posts;
    } catch (error) {
      signal?.throwIfAborted();
      trace('official_feed',{brand:profile.brand,url:feed,status:'unavailable'});
      return [];
    }
  });
  // Give each active account a first slot before considering its second post.
  const leads=[];
  for (let rank=0; rank<6; rank++) {
    const round=groups.map(posts=>posts[rank]).filter(Boolean).sort(comparePosts);
    leads.push(...round.map(({score,...post})=>post));
  }
  return leads;
}
