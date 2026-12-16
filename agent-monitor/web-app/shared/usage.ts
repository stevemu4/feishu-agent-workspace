export type UsageDetails = {
  from:string; to:string; pricingSnapshot:string;
  inputTokens:number; outputTokens:number; cacheHitTokens:number;
  modelCalls:number; searchCalls:number; fetchCalls:number; otherCalls:number;
};
const reasonLabels={failed:'失败或结果不明',provider:'供应商未匹配',model:'模型未匹配',expired:'快照不在有效期',missing:'用量不全或异常',other:'未记录原因'};
export type PriceReason=keyof typeof reasonLabels;
export const priceReasons=Object.keys(reasonLabels) as PriceReason[];
export type Usage = {unpricedReasons?:Record<PriceReason,number>;calls:number; failures:number; lowerCny:number; upperCny:number; unpriced:number; details?:UsageDetails; meteredSince?:number};
const integer=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const day=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
export function validUsage(value:unknown):value is Usage {
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const u=value as Usage;
  if(Object.keys(u).some(k=>!['calls','failures','lowerCny','upperCny','unpriced','unpricedReasons','details','meteredSince'].includes(k)))return false;
  if(![u.calls,u.failures,u.unpriced].every(integer)||u.unpriced>u.calls||u.failures>u.calls)return false;
  if(![u.lowerCny,u.upperCny].every(n=>Number.isFinite(n)&&n>=0)||u.upperCny<u.lowerCny)return false;
  if(u.meteredSince!==undefined&&(!integer(u.meteredSince)||u.meteredSince===0))return false;
  const r=u.unpricedReasons;
  if(r!==undefined&&(!r||typeof r!=='object'||Array.isArray(r)||Object.keys(r).some(k=>!Object.hasOwn(reasonLabels,k))||
    !priceReasons.every(k=>integer(r[k]))||priceReasons.reduce((sum,k)=>sum+r[k],0)!==u.unpriced))return false;
  if(u.details!==undefined){
    const d=u.details;
    if(!d||typeof d!=='object'||Array.isArray(d)||Object.keys(d).some(k=>!['from','to','pricingSnapshot','inputTokens','outputTokens','cacheHitTokens','modelCalls','searchCalls','fetchCalls','otherCalls'].includes(k)))return false;
    if(![d.from,d.to,d.pricingSnapshot].every(day)||d.from>d.to)return false;
    if(![d.inputTokens,d.outputTokens,d.cacheHitTokens,d.modelCalls,d.searchCalls,d.fetchCalls,d.otherCalls].every(integer))return false;
    if(d.cacheHitTokens>d.inputTokens||d.modelCalls+d.searchCalls+d.fetchCalls+d.otherCalls!==u.calls)return false;
  }
  return true;
}
export function usageAmount(u:Usage){
  if(u.calls===0||u.unpriced===u.calls)return '—';
  const money=(n:number)=>n>0&&n<0.01?'< ¥0.01':'¥'+n.toFixed(2);
  const lower=money(u.lowerCny),upper=money(u.upperCny);
  return lower===upper?lower:lower+' – '+upper;
}

export function pricingCoverage(u:Usage){
 const breakdown=u.unpricedReasons;
 if(!u.unpriced)return '';
 const parts=breakdown?priceReasons.filter(k=>breakdown[k]>0).map(k=>reasonLabels[k]+' '+breakdown[k]+' 次'):[];
 return parts.length?parts.join('、'):'未记录原因 '+u.unpriced+' 次';
}
