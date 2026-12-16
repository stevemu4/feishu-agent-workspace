import {AGENT_IDS,archiveKey,day,summarizeArchive,type AgentId,type UsageMonth,type Coverage} from '../shared/usage-history.ts';

type ReadMonth=(key:string)=>Promise<UsageMonth|null>;
type Range={from:string|null;to:string};
export const coverageKey=(id:AgentId)=>'usage/coverage/v1/'+id+'.json';
export function mergeCoverage(old:Coverage|null,next:UsageMonth):Coverage{
 if(old&&old.meteredSince<=next.meteredSince&&old.through>=next.through&&old.observedAt>=next.observedAt)return old;
 return {
  meteredSince:Math.min(old?.meteredSince??next.meteredSince,next.meteredSince),
  through:old&&old.through>next.through?old.through:next.through,
  observedAt:Math.max(old?.observedAt??0,next.observedAt)
 };
}

// Keys identify uploaded months (including empty months), while the compact
// coverage record carries meter start and the last confirmed archive boundary.
export async function readArchiveRange(keys:string[],range:Range,read:ReadMonth,readCoverage:(key:string)=>Promise<Coverage|null>){
 const selected:string[]=[];
 const coverage=new Map<AgentId,Coverage>();
 for(const id of AGENT_IDS){
  const prefix='usage/v1/'+id+'/';
  const months=keys.filter(k=>k.startsWith(prefix)&&k.endsWith('.json'))
    .map(k=>k.slice(prefix.length,-5)).filter(m=>day(m+'-01')).sort();
  const matches=months.filter(m=>(!range.from||m>=range.from.slice(0,7))&&m<=range.to.slice(0,7));
  const latest=months.at(-1);
  if(latest&&range.from&&!matches.includes(latest)){
   const meta=await readCoverage(coverageKey(id));
   // Before the first reconciliation of legacy data, read at most one latest
   // month for coverage. Never count its days outside the requested period.
   if(meta&&meta.through.slice(0,7)===latest)coverage.set(id,meta);
   else matches.push(latest);
  }
  selected.push(...matches.map(m=>archiveKey(id,m)));
 }
 const rows:UsageMonth[]=[];
 for(let i=0;i<selected.length;i+=12){
  const batch=selected.slice(i,i+12);
  const loaded=await Promise.all(batch.map(async k=>{
   const month=await read(k);
   if(!month||archiveKey(month.agent,month.month)!==k)throw Error('archive_incomplete');
   return month;
  }));
  rows.push(...loaded);
 }
 const agents={} as Record<AgentId,ReturnType<typeof summarizeArchive>>;
 for(const id of AGENT_IDS){
  agents[id]=summarizeArchive(rows.filter(m=>m.agent===id),range.from,range.to,coverage.get(id));
 }
 return agents;
}
