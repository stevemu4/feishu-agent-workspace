import fs from 'node:fs';
import path from 'node:path';
// Public CNY prices verified 2026-10-20. A range avoids guessing holidays or
// server-side peak/off-peak assignment. This is not a bill or shared-key total.
export const PRICE_SNAPSHOT = { date:'2026-10-20', validThrough:'2026-11-19', provider:'deepseek', source:'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/', currency:'CNY', models:{'deepseek-flash':{version:'DeepSeek-V4.1-Flash-1017',hit:[.02,.04],miss:[1,2],output:[4,8]},'deepseek-v4-pro':{version:'DeepSeek-V4-Pro-0813',hit:[.15,.30],miss:[4.5,9],output:[13.5,27]}}, toolSuccess:.005 };
export const beijingDay = (ms=Date.now()) => new Date(ms+8*3600000).toISOString().slice(0,10);
const numeric = n=>Number.isFinite(n)&&n>=0?n:null;
const unpriced=(code,reason)=>({lower:null,upper:null,code,reason});
const reasons=()=>({failed:0,provider:0,model:0,expired:0,missing:0,other:0});
export function estimateUsage({kind,model,usage,ok,at=Date.now(),provider='deepseek'}) {
  // Unknown/missing usage is never silently priced as zero.
  if(!ok)return unpriced('failed','失败或结果不确定，未估价');
  if(provider!==PRICE_SNAPSHOT.provider||String(model).startsWith('unpriced:'))return unpriced('provider','供应商没有匹配价目');
  const tool=['search','fetch'].includes(kind);
  if(!tool&&(!['chat','responses'].includes(kind)||typeof model!=='string'||!Object.hasOwn(PRICE_SNAPSHOT.models,model)))return unpriced('model','模型没有匹配价目');
  const date=beijingDay(at);
  if(date<PRICE_SNAPSHOT.date||date>PRICE_SNAPSHOT.validThrough)return unpriced('expired','不在价格快照有效期');
  if(tool)return {lower:PRICE_SNAPSHOT.toolSuccess,upper:PRICE_SNAPSHOT.toolSuccess,reason:'成功请求公开单价估算'};
  const price=PRICE_SNAPSHOT.models[model];
  const input=numeric(usage?.prompt_tokens),out=numeric(usage?.completion_tokens);
  if(!Number.isSafeInteger(input)||!Number.isSafeInteger(out))return unpriced('missing','响应未提供完整usage');
  const hit=numeric(usage?.prompt_cache_hit_tokens ?? usage?.prompt_tokens_details?.cached_tokens);
  if(hit!==null&&(!Number.isSafeInteger(hit)||hit>input))return unpriced('missing','缓存用量异常');
  return {lower:((hit===null?input*price.hit[0]:hit*price.hit[0]+(input-hit)*price.miss[0])+out*price.output[0])/1e6, upper:((hit===null?input*price.miss[1]:hit*price.hit[1]+(input-hit)*price.miss[1])+out*price.output[1])/1e6,reason:hit===null?'缓存命中未知，估算上下界':'峰谷价格估算上下界'};
}
export class UsageMeter {
  constructor(dir) {this.dir=dir;this.days=new Map();}
  record(row) {
    const event={at:Date.now(),...row};
    event.estimate=estimateUsage(event);event.pricingSnapshot=PRICE_SNAPSHOT.date;
    event.pricing={provider:PRICE_SNAPSHOT.provider,validThrough:PRICE_SNAPSHOT.validThrough,date:PRICE_SNAPSHOT.date,currency:PRICE_SNAPSHOT.currency,source:PRICE_SNAPSHOT.source,...(event.estimate.lower===null?{}:['search','fetch'].includes(event.kind)?{perSuccess:PRICE_SNAPSHOT.toolSuccess}:PRICE_SNAPSHOT.models[event.model]||{})};
    fs.mkdirSync(this.dir,{recursive:true,mode:0o700});
    fs.appendFileSync(path.join(this.dir,beijingDay(event.at)+'.jsonl'),JSON.stringify(event)+'\n',{mode:0o600});
  }
  // Cache daily aggregates only. Never keep raw events in memory across polls.
  readDay(name) {
    const file=path.join(this.dir,name);
    const fingerprint=()=>{
      const s=fs.statSync(file,{bigint:true});
      return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
    };
    const stamp=fingerprint();
    const previous=this.days.get(name);
    if(previous?.stamp===stamp)return previous.total;
    const total={calls:0,successes:0,failures:0,unpriced:0,unpricedReasons:reasons(),inputTokens:0,outputTokens:0,cacheHitTokens:0,lowerCny:0,upperCny:0,kinds:{}};
    const text=fs.readFileSync(file,'utf8');
    if(text&&!text.endsWith('\n'))throw Error('incomplete_ledger');
    for(const line of text.split('\n')){
      if(!line)continue;
      const row=JSON.parse(line);
      const kind=['chat','responses','search','fetch'].includes(row.kind)?row.kind:'other';
      total.calls++;
      total[row.ok?'successes':'failures']++;
      total.kinds[kind]=(total.kinds[kind]||0)+1;
      total.inputTokens+=numeric(row.usage?.prompt_tokens)||0;
      total.outputTokens+=numeric(row.usage?.completion_tokens)||0;
      total.cacheHitTokens+=numeric(row.usage?.prompt_cache_hit_tokens??row.usage?.prompt_tokens_details?.cached_tokens)||0;
      if(row.estimate?.lower==null||row.estimate?.upper==null){
        total.unpriced++;
        const code=row.estimate?.code;
        total.unpricedReasons[typeof code==='string'&&Object.hasOwn(total.unpricedReasons,code)?code:'other']++;
      }else{
        if(numeric(row.estimate.lower)===null||numeric(row.estimate.upper)===null||row.estimate.upper<row.estimate.lower)throw Error('invalid_estimate');
        total.lowerCny+=row.estimate.lower;
        total.upperCny+=row.estimate.upper;
      }
    }
    if(fingerprint()===stamp)this.days.set(name,{stamp,total});
    return total;
  }
  summary(from=beijingDay(),to=beijingDay()) {
    const result={from,to,calls:0,successes:0,failures:0,unpriced:0,unpricedReasons:reasons(),inputTokens:0,outputTokens:0,cacheHitTokens:0,lowerCny:0,upperCny:0,kinds:{},pricingSnapshot:PRICE_SNAPSHOT.date,scope:'仅此Agent升级后记录的调用；不含共享Key的其他程序，不是官方账单'};
    let files=[];try{files=fs.readdirSync(this.dir);}catch(e){if(e.code!=='ENOENT')throw e;}
    const requested=new Set(files.filter(n=>/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)&&n.slice(0,10)>=from&&n.slice(0,10)<=to));
    for(const name of this.days.keys())if(!requested.has(name))this.days.delete(name);
    for(const name of requested){
      const day=this.readDay(name);
      for(const field of ['calls','successes','failures','unpriced','inputTokens','outputTokens','cacheHitTokens','lowerCny','upperCny'])result[field]+=day[field];
      for(const [kind,count] of Object.entries(day.kinds))result.kinds[kind]=(result.kinds[kind]||0)+count;
      for(const code of Object.keys(day.unpricedReasons))result.unpricedReasons[code]+=day.unpricedReasons[code];
    }
    return result;
  }
}

// Independent per-Agent ledger. No prompts, responses, credentials or URLs persist.
export const usageMeter = new UsageMeter(path.join(process.cwd(),'data','api-usage'));
export function createMeteredFetch(meter) {
 return async function meteredFetch(url, options={}, fetchImpl=globalThis.fetch) {
  let endpoint;try{endpoint=new globalThis.URL(url);}catch{return fetchImpl(url,options);}
  if(!endpoint.pathname.endsWith('/chat/completions'))return fetchImpl(url,options);
  let body={};try{body=JSON.parse(options.body);}catch{/* Body is optional for transport failures. */}
  const model=typeof body.model==='string'&&/^[a-zA-Z0-9._:/-]{1,100}$/.test(body.model)?body.model:'unknown';
  const started=Date.now();let response,usage;
  try {
   response=await fetchImpl(url,options);
   if(response.ok&&typeof response.clone==='function')try{
    const payload=await response.clone().json(),raw=payload.usage||{};
    const valid=n=>Number.isSafeInteger(n)&&n>=0?n:undefined;
    usage={prompt_tokens:valid(raw.prompt_tokens),completion_tokens:valid(raw.completion_tokens),prompt_cache_hit_tokens:valid(raw.prompt_cache_hit_tokens??raw.prompt_tokens_details?.cached_tokens)};
   }catch{/* Missing usage remains unpriced. */}
   return response;
  } finally {
   try{meter.record({kind:'chat',model:endpoint.hostname==='api.deepseek.com'?model:'unpriced:'+model,ok:!!response?.ok,status:response?.status??null,elapsedMs:Date.now()-started,usage});}
   catch{console.error('monitor_usage_write_failed');}
  }
 };
}
const runtimeFetch = createMeteredFetch(usageMeter);
// Node test workers must never write synthetic calls into a live ledger.
export const meteredFetch = (url,options) => process.env.NODE_TEST_CONTEXT ? globalThis.fetch(url,options) : runtimeFetch(url,options);
export function runtimeSnapshot(wsClient,meter,startedAt,now=Date.now()) {
 const state=wsClient.getConnectionStatus?.().state??'unknown';
 const since=beijingDay(startedAt),from=[beijingDay(now).slice(0,7)+'-01',since].sort().at(-1);
 return {version:1,pid:process.pid,observedAt:now,meteredSince:startedAt,connection:state==='connected'?'connected':state==='unknown'?'unknown':'disconnected',usage:meter.summary(from,beijingDay(now))};
}
export function startRuntimeMonitor(wsClient,{meter=usageMeter,directory=path.join(process.cwd(),'data'),intervalMs=15000}={}) {
 let since=Date.now();
 try{
  fs.mkdirSync(meter.dir,{recursive:true,mode:0o700});
  const marker=path.join(meter.dir,'started.json');
  try{const old=JSON.parse(fs.readFileSync(marker,'utf8'));if(Number.isSafeInteger(old.at)&&old.at>0)since=old.at;else throw new Error('invalid marker');}
  catch(e){if(e.code!=='ENOENT')throw e;fs.writeFileSync(marker,JSON.stringify({at:since}),{mode:0o600,flag:'wx'});}
 }catch{console.error('monitor_start_marker_failed');return null;}
 const tick=()=>{try{
  const snapshot=runtimeSnapshot(wsClient,meter,since);
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  const dest=path.join(directory,'monitor-runtime.json'),tmp=dest+'.'+process.pid+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(snapshot),{mode:0o600});fs.renameSync(tmp,dest);
 }catch{console.error('monitor_snapshot_failed');}};
 tick();const timer=globalThis.setInterval(tick,intervalMs);timer.unref();return timer;
}
