import fs from 'node:fs';
import path from 'node:path';
// Public CNY prices verified 2026-10-20. A range avoids guessing holidays or
// server-side peak/off-peak assignment. This is not a bill or shared-key total.
export const PRICE_SNAPSHOT = { date:'2026-10-20', source:'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/', currency:'CNY', models:{'deepseek-flash':{version:'DeepSeek-V4.1-Flash-1017',hit:[.02,.04],miss:[1,2],output:[4,8]},'deepseek-v4-pro':{version:'DeepSeek-V4-Pro-0813',hit:[.15,.30],miss:[4.5,9],output:[13.5,27]}}, toolSuccess:.005 };
export const beijingDay = (ms=Date.now()) => new Date(ms+8*3600000).toISOString().slice(0,10);
const numeric = n=>Number.isFinite(n)&&n>=0?n:null;
export function estimateUsage({kind,model,usage,ok,at=Date.now()}) {
  // Unknown/missing usage is never silently priced as zero.
  if (!ok) return {lower:null,upper:null,reason:'失败或结果不确定，未估价'};
  if (beijingDay(at) > '2026-11-19')return {lower:null,upper:null,reason:'价格快照过期'};
  if (['search','fetch'].includes(kind))return {lower:.005,upper:.005,reason:'成功请求公开单价估算'};
  const price=PRICE_SNAPSHOT.models[model];
  if(!price)return {lower:null,upper:null,reason:'模型未知或价格快照过期'};
  const input=numeric(usage?.prompt_tokens),out=numeric(usage?.completion_tokens);
  if(input===null||out===null)return {lower:null,upper:null,reason:'响应未提供完整usage'};
  const hit=numeric(usage?.prompt_cache_hit_tokens ?? usage?.prompt_tokens_details?.cached_tokens);
  if(hit!==null && hit>input)return {lower:null,upper:null,reason:'缓存用量异常'};
  return {lower:((hit===null?input*price.hit[0]:hit*price.hit[0]+(input-hit)*price.miss[0])+out*price.output[0])/1e6, upper:((hit===null?input*price.miss[1]:hit*price.hit[1]+(input-hit)*price.miss[1])+out*price.output[1])/1e6,reason:hit===null?'缓存命中未知，估算上下界':'峰谷价格估算上下界'};
}
export class UsageMeter {
  constructor(dir) {this.dir=dir;}
  record(row) {
    const event={at:Date.now(),...row};
    event.estimate=estimateUsage(event);event.pricingSnapshot=PRICE_SNAPSHOT.date;
    event.pricing={date:PRICE_SNAPSHOT.date,currency:PRICE_SNAPSHOT.currency,source:PRICE_SNAPSHOT.source,...(['search','fetch'].includes(event.kind)?{perSuccess:PRICE_SNAPSHOT.toolSuccess}:PRICE_SNAPSHOT.models[event.model]||{})};
    fs.mkdirSync(this.dir,{recursive:true,mode:0o700});
    fs.appendFileSync(path.join(this.dir,beijingDay(event.at)+'.jsonl'),JSON.stringify(event)+'\n',{mode:0o600});
  }
  summary(from=beijingDay(),to=beijingDay()) {
    const result={from,to,calls:0,successes:0,failures:0,unpriced:0,inputTokens:0,outputTokens:0,cacheHitTokens:0,lowerCny:0,upperCny:0,kinds:{},pricingSnapshot:PRICE_SNAPSHOT.date,scope:'仅此Agent升级后记录的调用；不含共享Key的其他程序，不是官方账单'};
    let files=[];try{files=fs.readdirSync(this.dir);}catch(e){if(e.code!=='ENOENT')throw e;}
    for(const name of files.filter(n=>/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)&&n.slice(0,10)>=from&&n.slice(0,10)<=to)) for(const line of fs.readFileSync(path.join(this.dir,name),'utf8').split('\n')) {
      if(!line)continue;let row;try{row=JSON.parse(line);}catch{continue;}
      result.calls++;result[row.ok?'successes':'failures']++;result.kinds[row.kind]=(result.kinds[row.kind]||0)+1;
      result.inputTokens+=numeric(row.usage?.prompt_tokens)||0;result.outputTokens+=numeric(row.usage?.completion_tokens)||0;result.cacheHitTokens+=numeric(row.usage?.prompt_cache_hit_tokens ?? row.usage?.prompt_tokens_details?.cached_tokens)||0;
      if(row.estimate?.lower==null)result.unpriced++;else{result.lowerCny+=row.estimate.lower;result.upperCny+=row.estimate.upper;}
    }
    return result;
  }
}
export const usageMeter = new UsageMeter(path.join(process.cwd(),'runtime','usage'));
export async function meterFetch(fetchImpl,url,options={}) {
  let u;try{u=new URL(url);}catch{return fetchImpl(url,options);}
  if(u.hostname!=='api.deepseek.com')return fetchImpl(url,options);
  const kind=u.pathname.endsWith('/search')?'search':u.pathname.endsWith('/fetch')?'fetch':u.pathname.endsWith('/chat/completions')?'chat':u.pathname.endsWith('/responses')?'responses':null;
  if(!kind)return fetchImpl(url,options);
  let body={};try{body=JSON.parse(options.body);}catch{}
  const started=Date.now();let response,usage,responseModel;
  try {
    response=await fetchImpl(url,options);
    // Parse only a clone. The caller retains its original stream.
    if(response.ok&&['chat','responses'].includes(kind)&&typeof response.clone==='function') {
      try { const data=await response.clone().json();responseModel=typeof data.model==='string'?data.model.slice(0,100):undefined;const raw=data.usage||{};usage={prompt_tokens:raw.prompt_tokens??raw.input_tokens,completion_tokens:raw.completion_tokens??raw.output_tokens,prompt_cache_hit_tokens:raw.prompt_cache_hit_tokens??raw.prompt_tokens_details?.cached_tokens??raw.input_tokens_details?.cached_tokens}; }catch{}
    }
    return response;
  } finally {
    try {usageMeter.record({kind,model:typeof body.model==='string'?body.model:'',ok:!!response?.ok,status:response?.status||null,elapsedMs:Date.now()-started,usage,responseModel});}
    catch { console.error('usage_record_failed: 本次调用统计未能落盘'); }
  }
}
export function describeUsage(s) {return `${s.from}至${s.to} 本机调用\n总计${s.calls}次；成功${s.successes}，失败/不确定${s.failures}\n模型${s.kinds.chat||0}次，搜索${s.kinds.search||0}次，抓取${s.kinds.fetch||0}次\n已记录输入${s.inputTokens} tokens，输出${s.outputTokens} tokens，缓存命中${s.cacheHitTokens} tokens\n已估价部分约¥${s.lowerCny.toFixed(4)}–¥${s.upperCny.toFixed(4)}；另有${s.unpriced}次未估价\n${s.scope}。价格快照${s.pricingSnapshot}，峰谷价格给出区间。`;}
