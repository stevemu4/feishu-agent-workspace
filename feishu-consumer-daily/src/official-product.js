import {accountByName} from './brand-accounts.js';
import {isValidDateString} from './safety.js';
import {withoutTopics, newsProblem} from './news-facts.js';

const brackets = /【([^【】\n]{2,36})】|「([^「」\n]{2,36})」|“([^“”\n]{2,36})”|『([^『』\n]{2,36})』/gu;
const calendar = /(?<![\d.])(?:(20\d\d)[年./-])?(\d{1,2})[月./-](\d{1,2})(?:日|号)?(?![\d.元折%])/gu;
const returns = /重新上架|重返菜单|恢复供应|回归|返场|回来了|回来啦/;
const launches = /上新|推出|上架|上市|开售|发售|首发/;
const uncertain = /暂未|并未|还没|未(?:回归|上新|返场|上市|开售|推出)|不(?:再|会|是|曾)?(?:推出|返场|上新|上市|开售)|未定|未确认|未官宣|暂不|不再|不会|不回|没回|尚未|并非|没有|传闻|据传|有望|预计|计划|拟于|拟将|或将|可能|取消|推迟|延期|辟谣|否认|去年|往年|此前|曾经|猜猜|猜一猜|期待|希望|[?？]|抽奖|开奖|优惠券|买一送一|返场投票|周边|联名|联动|门店开业|恢复营业|瓶装|罐装|零售装|速溶|即饮|仅在|仅限|只在|仅售|专供|专属|限定门店|部分门店|指定门店|试销|试点|限量|区域限定|城市限定|限时|售罄|下架|截止|截至|结束|到期|预售|预订|预约|投票|集赞|征集|抽取|福利|付定金/;

export function officialContext(source) {
  const profile = accountByName.get(source.officialAccount);
  if (!profile || !/^https:\/\/(?:www\.)?sina\.cn\/news\/detail\/\d+\.html(?:[?#]|$)/.test(source.url) ||
      !isValidDateString(source.publishedAt) || !source.body || source.body.length > 2000) return null;
  return {brand:profile.brand, account:profile.account, body:source.body};
}

// Discovery only. A product and a date justify reading the full post, never publication.
export function datedProductLead(text) {
  return [...text.matchAll(brackets)].length === 1 && [...text.matchAll(calendar)].length > 0;
}

function schedule(lines, publishedAt) {
  const dates = [];
  for (const line of lines) {
    for (const [quote,yyyy,m,d] of line.text.matchAll(calendar)) {
      let year = Number(yyyy || publishedAt.slice(0,4));
      if (!yyyy && publishedAt.slice(5,7)==='12' && Number(m)===1) year++;
      const date = [year,m.padStart(2,'0'),d.padStart(2,'0')].join('-');
      if (!isValidDateString(date) || date < publishedAt || Date.parse(date)-Date.parse(publishedAt)>31*86400000) return null;
      dates.push({date,quote,line:line.id});
    }
  }
  if (!dates.length || dates.some(d=>d.date!==dates[0].date)) return null;
  return dates.find(d=>d.line!=='title') || dates[0];
}

function productSpan(lines, brand, proposed) {
  // Headlines often contain a campaign slogan. Prefer the explicit product in the post.
  const names = [];
  for (const line of lines) {
    for (const match of line.text.matchAll(brackets)) {
      const name = match.slice(1).find(Boolean);
      names.push({name,line:line.id,quote:match[0],text:line.text});
    }
  }
  const inBody = names.filter(x=>x.line!=='title');
  const pool = inBody.length ? inBody : names;
  if (pool.length) {
    if (new Set(pool.map(x=>x.name)).size!==1) return null;
    const product = pool[0];
    if (inBody.length && names.some(x=>x.line==='title' && x.name!==product.name &&
        (x.text.includes(brand+x.quote) || /(?:回归|上新|返场|上市|开售)/.test(x.text)))) return null;
    if (!product.text.includes(brand) && !/新品|回归|返场|上新|开售|上市|拿铁|咖啡|茶|奶|果汁/.test(product.text)) return null;
    return product;
  }
  // An unquoted name can be supplied by the editor only when a whole labelled
  // field in the source independently confirms it. Never accept a free-form fact.
  if (!proposed || typeof proposed.productName!=='string') return null;
  const name = proposed.productName.trim();
  const line = lines.find(x=>x.text.replace(/^(?:品名|产品名称|新品名称)[：:]\s*/,'')===name && /^(?:品名|产品名称|新品名称)[：:]/.test(x.text));
  return line ? {name,line:line.id,quote:name,text:line.text} : null;
}

// Rebuild every field from the same verified post on each validation pass.
// The announcement date is in the reporting window. The separately evidenced
// schedule may be later and never constitutes proof the product is on sale.
export function officialProductItem(source, proposed) {
  const context = officialContext(source);
  if (!context) return null;
  const lines = [source.title || '', ...context.body.split('\n')].map((text,i)=>({
    id:i ? 'L'+i : 'title', text:withoutTopics(text).trim()
  })).filter(x=>x.text);
  const text = lines.map(x=>x.text).join('\n');
  if (uncertain.test(text) || /https?:\/\/|转发\(\d+\)评论/.test(text)) return null;
  const profile = accountByName.get(context.account);
  if (profile.productNames && !profile.productNames.some(name=>text.includes(name))) return null;
  if ([...accountByName.values()].some(p=>p!==profile && text.includes(p.brand))) return null;
  const brand = context.brand==='一点点' && text.includes('1点点') ? '1点点' : context.brand;
  const product = productSpan(lines,brand,proposed);
  const when = schedule(lines,source.publishedAt);
  if (product && !(product.line==='title' ? source.title : source.body.split('\n')[Number(product.line.slice(1))-1]).includes(product.quote)) return null;
  if (!product || !when || product.name===brand || /[【】「」#＃\[\]<>]|周边|活动|公告|预告|福利|优惠|抽奖|门店|口令|话题|好消息/.test(product.name)) return null;
  const signals = lines.map(line=>({...line,word:line.text.replaceAll(product.name,'')}));
  const back = signals.find(x=>returns.test(x.word));
  const launch = signals.find(x=>launches.test(x.word.replaceAll('重新上架','')));
  const cue = back || launch;
  if (!cue || (back && launch && /首发|首次上市/.test(launch.word))) return null;
  const verb = cue.word.match(back ? returns : launches)[0];
  if (!cue.text.includes(verb) || /(?:视频|海报|店铺|直播|活动|挑战|赠品|会员|优惠|套餐|红包|口令|明星|嘉宾|代言人)/.test(cue.text)) return null;
  if (!cue.text.includes(product.name) && ![...cue.text.matchAll(calendar)].length &&
      !/^(?:新品|正式|即将|限时|经典|人气)*(?:回归|返场|重新上架|上新|开售|上市)[！!。]?$/.test(cue.text)) return null;
  if (/回来了|回来啦/.test(verb) && !cue.text.includes(product.name) &&
      !/酸甜|味道|口味|风味|饮品|茶香|香气|果香|老朋友/.test(cue.text)) return null;
  const action = back ? '新品回归' : '新品上新';
  const date = when.date;
  const confirmed = proposed?.productName===product.name && proposed?.scheduledDate===date &&
    proposed?.action===action && [brand,context.brand].includes(proposed?.brand);
  const label = (date.slice(0,4)===source.publishedAt.slice(0,4)?'':date.slice(0,4)+'年')+
    Number(date.slice(5,7))+'月'+Number(date.slice(8))+'日';
  const fact = brand+'官宣「'+product.name+'」'+(date>source.publishedAt?'将于':'于')+label+(back?'回归':verb)+'。';
  if (newsProblem(fact,action,brand,product.name)) return null;
  return {sourceId:source.id,brand,category:'tea',action,productName:product.name,
    officialProduct:true,scheduledDate:date,announcedAt:source.publishedAt,fact,
    extraction:confirmed ? 'model_verified' : 'source_verified',
    fieldEvidence:{brand:context.account,product:{line:product.line,quote:product.quote},
      action:{line:cue.id,quote:verb},date:when}};
}
