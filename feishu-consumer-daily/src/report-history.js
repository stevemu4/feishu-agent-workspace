import { createHash } from 'node:crypto';
import { shiftDate } from './job-ledger.js';
export function newsFromReport(report) {
  let category='tea'; const items=[];
  for(const line of String(report).split('\n')) {
    if(line.includes('📦'))category='fmcg';
    const m=line.match(/^[①②③④⑤⑥⑦⑧⑨⑩⑪⑫]\s*【([^】]+)】([^：]+)：(.+?)｜\s*\[来源\]\((https?:\/\/[^)]+)\)/);
    if(m)items.push({brand:m[1],action:m[2],fact:m[3].replace(/^\d{4}-\d{2}-\d{2}(?:报道|活动)，/,''),url:m[4],category});
  }
  return items;
}
const grams = s=>new Set([...String(s)].slice(0,-2).map((_,i)=>s.slice(i,i+3)));
const numbers = s=>[...new Set(String(s).replace(/(?:20\d{2}年)?\d{1,2}月\d{1,2}日/g,'').match(/\d+(?:\.\d+)?/g)||[])].sort().join(',');
export function sameNews(a,b) {
  // A shorter extract of the same article is still the delivered event. New
  // numeric facts (for example a changed price) continue through the old gate.
  const dates = text => String(text).match(/(?:20\d{2}年)?\d{1,2}月\d{1,2}日/g) || [];
  const left=dates(a.fact),right=dates(b.fact);
  if(left.length && right.length && left.join()!==right.join()) return false;
  const products = text => [...String(text).matchAll(/[「“《]([^」”》]{2,30})[」”》]/gu)].map(m=>m[1]);
  const offered=products(a.fact),prior=products(b.fact);
  if(prior.length && offered.some(product=>!prior.includes(product)))return false;
  const normalized = value => String(value).normalize('NFKC').replace(/[\s，,。!！、；;「」“”‘’"《》]/gu,'');
  if (a.action===b.action && normalized(a.brand)===normalized(b.brand)
      && normalized(a.fact).length>=10 && normalized(a.fact)===normalized(b.fact)) return true;
  const aUrl=a.source?.url||a.url, bUrl=b.source?.url||b.url;
  const relatedBrand=a.brand&&b.brand&&(a.brand.includes(b.brand)||b.brand.includes(a.brand));
  if(aUrl && aUrl===bUrl && relatedBrand && a.action===b.action) {
    const previous=new Set(numbers(b.fact).split(',').filter(Boolean));
    const current=numbers(a.fact).split(',').filter(Boolean);
    if(current.every(n=>previous.has(n)))return true;
  }
  if(a.brand!==b.brand||a.action!==b.action||numbers(a.fact)!==numbers(b.fact))return false;
  if(a.fact===b.fact)return true;
  const x=grams(a.fact),y=grams(b.fact);
  const overlap=[...x].filter(v=>y.has(v)).length/Math.max(1,Math.max(x.size,y.size));
  return overlap>.72;
}
export function deliveredHistory(ledger,recipientSuffix,targetDate) {
  const jobs=Object.entries(ledger.load().jobs).filter(([id,j])=>id.startsWith('daily:')&&id.endsWith(':'+recipientSuffix)&&j.status==='sent'&&j.date>=shiftDate(targetDate,-7)&&j.date<targetDate&&typeof j.report==='string');
  return { fingerprint:createHash('sha256').update(JSON.stringify(jobs.map(([id,j])=>[id,j.deliveredAt,j.report]))).digest('hex').slice(0,16), items:jobs.flatMap(([,j])=>newsFromReport(j.report).map(item=>({...item,reportDate:j.date}))) };
}
export function excludeDelivered(selection, evidence, history, validate, date, options) {
  const {items}=validate(selection,evidence,date,options);
  const duplicates=items.filter(item=>history.some(old=>sameNews(item,old)));
  const remaining=selection.items.filter(item=>!duplicates.some(d=>d.sourceId===item.sourceId));
  return { selection:{...selection,items:remaining,focusId:remaining[0]?.sourceId,followupIds:(selection.followupIds||[]).filter(id=>remaining.some(i=>i.sourceId===id))}, duplicates:duplicates.map(i=>i.sourceId) };
}
