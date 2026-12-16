import {verify} from 'node:crypto';
import {validUsage,priceReasons,type Usage} from './usage.ts';
export const AGENT_IDS=['consumer','project','contract','meeting'] as const;
export type AgentId=typeof AGENT_IDS[number];
export type DailyUsage={date:string;usage:Usage};
export type UsageMonth={version:1;agent:AgentId;month:string;observedAt:number;meteredSince:number;through:string;days:DailyUsage[]};
export const day=(v:unknown):v is string=>typeof v==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
export const beijingDay=(now=Date.now())=>new Date(now+8*3600000).toISOString().slice(0,10);
export const shiftDay=(date:string,n:number)=>new Date(Date.parse(date+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
export const archiveKey=(agent:AgentId,month:string)=>`usage/v1/${agent}/${month}.json`;
export const historySigningMessage=(body:string)=>Buffer.from('agent-monitor-usage:v1\n'+body);
export function validHistorySignature(body:string,sig:string|null,key:string){try{return !!sig&&/^[A-Za-z0-9_-]{86}$/.test(sig)&&verify(null,historySigningMessage(body),key,Buffer.from(sig,'base64url'))}catch{return false}}
export function parseUsageMonth(v:unknown,now=Date.now()):UsageMonth{
 const fail=()=>{throw Error('invalid_usage_archive')};
 if(!v||typeof v!=='object'||Array.isArray(v))return fail();const x=v as UsageMonth;
 if(Object.keys(x).some(k=>!['version','agent','month','observedAt','meteredSince','through','days'].includes(k))||x.version!==1||!AGENT_IDS.includes(x.agent)||!/^20\d{2}-\d{2}$/.test(x.month)||!day(x.month+'-01'))return fail();
 if(!Number.isSafeInteger(x.observedAt)||x.observedAt>now+30000||now-x.observedAt>120000)throw Error('clock_out_of_range');
 if(!Number.isSafeInteger(x.meteredSince)||x.meteredSince<=0||x.meteredSince>x.observedAt||!day(x.through)||x.through>beijingDay(x.observedAt)||x.through<beijingDay(x.meteredSince)||x.month>x.through.slice(0,7))return fail();
 if(!Array.isArray(x.days)||x.days.length>31)return fail();const dates=new Set();
 for(const d of x.days){
  if(!d||typeof d!=='object'||Object.keys(d).some(k=>!['date','usage'].includes(k))||!day(d.date)||!d.date.startsWith(x.month+'-')||d.date>x.through||d.date<beijingDay(x.meteredSince)||dates.has(d.date)||!validUsage(d.usage)||!d.usage.details||d.usage.details.from!==d.date||d.usage.details.to!==d.date)return fail();
  dates.add(d.date);
 }
 return x;
}
// Keep every archived day. Missing/truncated local files must not erase cloud history.
export function mergeUsageMonth(old:UsageMonth|null,next:UsageMonth):UsageMonth{
 if(!old)return next;
 if(old.agent!==next.agent||old.month!==next.month)throw Error('archive_key_mismatch');
 if(old.observedAt>=next.observedAt)return old;
 const days=new Map(old.days.map(d=>[d.date,d]));
 for(const row of next.days){const prev=days.get(row.date);if(prev&&row.usage.calls<prev.usage.calls)throw Error('ledger_regression');days.set(row.date,row);}
 return {...next,meteredSince:Math.min(old.meteredSince,next.meteredSince),through:old.through>next.through?old.through:next.through,days:[...days.values()].sort((a,b)=>a.date.localeCompare(b.date))};
}
export function selectRange(params:URLSearchParams,now=Date.now()){
 const today=beijingDay(now),range=params.get('range')||'7d';
 if(range==='all')return {range,from:null,to:today};
 if(range==='7d'||range==='30d')return {range,from:shiftDay(today,range==='7d'?-6:-29),to:today};
 const from=params.get('from'),to=params.get('to');
 if(range!=='custom'||!day(from)||!day(to)||from>to||to>today)throw Error('invalid_date_range');
 return {range,from,to};
}
export type Coverage=Pick<UsageMonth,'meteredSince'|'through'|'observedAt'>;
export function summarizeArchive(months:UsageMonth[],from:string|null,to:string,index?:Coverage){
 const coverage:Coverage[]=index?[...months,index]:months;
 if(!coverage.length)return null;
 const meteredSince=Math.min(...coverage.map(m=>m.meteredSince)),availableFrom=beijingDay(meteredSince),through=coverage.map(m=>m.through).sort().at(-1)!;
 const start=from||availableFrom;
 const days=months.flatMap(m=>m.days).filter(d=>d.date>=start&&d.date<=to).sort((a,b)=>b.date.localeCompare(a.date));
 const u:Usage={calls:0,failures:0,unpriced:0,lowerCny:0,upperCny:0,meteredSince,details:{from:start,to,pricingSnapshot:'2000-01-01',inputTokens:0,outputTokens:0,cacheHitTokens:0,modelCalls:0,searchCalls:0,fetchCalls:0,otherCalls:0}};
 for(const {usage:v} of days){for(const k of ['calls','failures','unpriced','lowerCny','upperCny'] as const)u[k]+=v[k];if(v.details){for(const k of ['inputTokens','outputTokens','cacheHitTokens','modelCalls','searchCalls','fetchCalls','otherCalls'] as const)u.details![k]+=v.details[k];if(v.details.pricingSnapshot>u.details!.pricingSnapshot)u.details!.pricingSnapshot=v.details.pricingSnapshot;}}
 const counts={failed:0,provider:0,model:0,expired:0,missing:0,other:0};
 for(const {usage:v} of days){
  if(v.unpricedReasons)for(const k of priceReasons)counts[k]+=v.unpricedReasons[k];
  else counts.other+=v.unpriced;
 }
 u.unpricedReasons=counts;
 // The collector uploads every month from the meter start to the current month, so an absent month means
 // "not archived yet", not "no calls". Report it instead of letting `through` imply full coverage.
 const have=new Set(months.map(m=>m.month)),gaps:string[]=[];
 for(let m=availableFrom.slice(0,7);m<=through.slice(0,7);m=shiftDay(m+'-28',4).slice(0,7))if(!have.has(m)&&m>=start.slice(0,7)&&m<=to.slice(0,7))gaps.push(m);
 // Presence of an archive (including an empty month) proves upload, not absence of lost local data.
 // No business-level daily coverage marker exists, so completeness must remain explicitly unknown.
 return {usage:u,days,availableFrom,through,gaps,completeness:'unverified' as const,updatedAt:Math.max(...coverage.map(m=>m.observedAt))};
}
export type UsageHistoryResult={range:string;from:string|null;to:string;agents:Record<AgentId,ReturnType<typeof summarizeArchive>>};
