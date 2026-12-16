export const labels:Record<string,string>={healthy:'运行正常',limited:'等待验证',attention:'需要关注',down:'进程离线',stale:'数据已过期',missing:'等待接入',loading:'正在读取',unknown:'状态未知'};
// Pure view logic shared by the dashboard components, kept out of .tsx so it can be unit tested.

export const PAGE_STALE_MS = 90_000;
export function snapshotState(data:{serverTime:number;receivedAt:number|null;freshness:string}|null, loadedAt:number, localNow:number) {
  const pageStale = !!data && localNow-loadedAt > PAGE_STALE_MS;
  const expired = data?.freshness === 'stale' || (!!data && !pageStale && heartbeatState({...data,loadedAt,now:localNow}).reason==='collector');
  const now = data ? data.serverTime + (pageStale ? 0 : Math.max(0,localNow-loadedAt)) : 0;
  return {pageStale,expired,now};
}
export function heartbeatLabel(hasData:boolean,hasHeartbeat:boolean,expired:boolean,pageStale:boolean,error:boolean) {
  if (!hasData) return error ? '暂时无法读取' : '正在读取';
  if (!hasHeartbeat) return pageStale ? '上次同步时尚无心跳' : '等待首次心跳';
  if (pageStale) return expired ? '上次同步时心跳已过期' : '上次同步时心跳有效';
  return expired ? '心跳已过期' : '心跳有效';
}
export type VerdictInput={hasData:boolean;error:boolean;hasPacket:boolean;expired:boolean;pageStale?:boolean;expiredReason?:'page'|'collector';syncedAt?:string;agents:{name:string;status:string}[]};
export type Verdict={tone:'quiet'|'ok'|'wait'|'warn'|'bad';text:string};

const GROUPS:[string[],string,Verdict['tone']][]=[
 [['down'],'进程离线','bad'],
 [['attention'],'需要关注','warn'],
 [['missing'],'等待接入','wait'],
 [['unknown'],'状态未知','wait'],
 [['limited'],'等待验证','wait'],
];
const RANK:Record<Verdict['tone'],number>={quiet:0,ok:1,wait:2,warn:3,bad:4};

// A verdict is built from segments so the UI can turn each named agent into a link while the plain-text
// form (verdictFor) stays byte-for-byte what it always was.
export type VerdictSegment={text:string}|{agent:string;name:string};
export type VerdictParts={tone:Verdict['tone'];segments:VerdictSegment[]};
export type VerdictPartsInput=Omit<VerdictInput,'agents'>&{agents:{id?:string;name:string;status:string}[]};

// "All good" only when every defined agent reports healthy. Anything else is named, so the sentence always
// accounts for every agent (an old three-agent packet leaves meeting "missing", never silently "healthy").
export function verdictParts({hasData,error,hasPacket,expired,pageStale,expiredReason,syncedAt,agents}:VerdictPartsInput):VerdictParts{
 const plain=(tone:Verdict['tone'],text:string):VerdictParts=>({tone,segments:[{text}]});
 if(!hasData)return plain('quiet',error?'读不到运行状态。':'正在读取运行状态…');
 if(expiredReason==='page'&&syncedAt)return plain('wait','页面和监控站的连接中断了，下面是 '+syncedAt+' 同步的记录。');
 if(pageStale)return plain(expired?'bad':'wait','页面超过 90 秒未同步，以下为上次记录。');
 if(!hasPacket)return plain('wait','还没收到服务器的第一次上报。');
 if(expired)return plain('bad','服务器心跳中断了，下面是最后一次收到的记录。');
 const healthy=agents.filter(a=>a.status==='healthy');
 if(healthy.length===agents.length)return plain('ok',`${agents.length} 个 Agent 都在正常运行。`);
 let tone:Verdict['tone']='ok';const segments:VerdictSegment[]=[];const named=new Set<string>();
 const group=(hit:typeof agents,label:string)=>{
  if(segments.length)segments.push({text:'，'});
  hit.forEach((a,i)=>{if(i)segments.push({text:'、'});segments.push({agent:a.id??a.name,name:a.name});});
  segments.push({text:label});
 };
 for(const [statuses,label,t] of GROUPS){const hit=agents.filter(a=>statuses.includes(a.status));if(!hit.length)continue;
  group(hit,label);hit.forEach(a=>named.add(a.name));if(RANK[t]>RANK[tone])tone=t;}
 const other=agents.filter(a=>a.status!=='healthy'&&!named.has(a.name));
 if(other.length){group(other,'状态未知');if(RANK.wait>RANK[tone])tone='wait';}
 segments.push({text:healthy.length?`，其余 ${healthy.length} 个运行正常。`:'。'});
 return{tone,segments};
}
export function verdictFor(input:VerdictInput):Verdict{
 const {tone,segments}=verdictParts(input);
 return{tone,text:segments.map(s=>'text' in s?s.text:s.name).join('')};
}

export type CoverageArchive={availableFrom:string;through:string;gaps?:string[];completeness?:'unverified'};
export const INTEGRITY_NOTE='仅汇总已保存记录，完整性未核实';
const days=(a:string,b:string)=>Math.round((Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/86400000);

// Ledger coverage of the selected range. Every condition that would make a total read as complete when it
// is not: refresh failed, range starts before metering, range ends after the last archive, missing months.
export function coverageWarnings(archive:CoverageArchive|null|undefined,range:{from?:string|null;to?:string}|null|undefined,error=false):string[]{
 if(!archive)return[];
 const gaps=archive.gaps??[],from=range?.from,to=range?.to;
 return[
  error&&'最近一次刷新失败，这里是上次读到的结果',
  !!from&&from<archive.availableFrom&&`${archive.availableFrom} 才开始计量，所选范围内有 ${days(from,to&&to<archive.availableFrom?new Date(Date.parse(to+'T00:00:00Z')+86400000).toISOString().slice(0,10):archive.availableFrom)} 天尚未计量`,
  !!to&&archive.through<to&&`只归档到 ${archive.through}，之后的调用还没同步`,
  gaps.length>0&&`缺少 ${gaps.join('、')} 的归档，金额可能偏低`,
  INTEGRITY_NOTE,
 ].filter(Boolean) as string[];
}

export type Selection = {range:'7d'|'30d'|'all'|'custom'; from?:string; to?:string};
export function selectionFor(params:Pick<URLSearchParams,'get'>, today:string):Selection {
  const range=params.get('range'), from=params.get('from'), to=params.get('to');
  if(range==='30d'||range==='all') return {range};
  function valid(day:string|null):day is string {
    if(!day||!/^20\d{2}-\d{2}-\d{2}$/.test(day)) return false;
    const parsed=Date.parse(day+'T00:00:00Z');
    return Number.isFinite(parsed)&&new Date(parsed).toISOString().startsWith(day);
  }
  if(range==='custom'&&valid(from)&&valid(to)&&from<=to&&to<=today) return {range,from,to};
  return {range:'7d'};
}
export function alignDates(from:string,to:string,edited:'from'|'to',value:string,today:string) {
  const day=value>today?today:value;
  if(edited==='from') return {from:day,to:day&&to<day?day:to};
  return {from:day&&from>day?day:from,to:day};
}
export function rangeLabel(range:{range:string;from?:string|null;to?:string}|null) {
  if(!range)return 'API 费用';
  if(range.range==='custom'&&range.from&&range.to){
    const cross=range.from.slice(0,4)!==range.to.slice(0,4);
    const label=(d:string)=>d.split('-').slice(cross?0:1).map(Number).join('/');
    return label(range.from)+(range.from===range.to?'':'–'+label(range.to))+' 估算';
  }
  return range.range==='all'?'累计估算':range.range==='30d'?'近 30 天估算':'近 7 天估算';
}
export function coverageIssues(archive:(CoverageArchive & {usage?:{unpriced:number}})|null|undefined, range:{from?:string|null;to?:string}|null|undefined,error=false) {
  const issues=coverageWarnings(archive,range,error).filter(note=>note!==INTEGRITY_NOTE);
  if(archive?.usage?.unpriced) issues.push(archive.usage.unpriced+' 次调用未计价');
  return issues;
}
export function relativeAge(ms:number) {
  const s=Math.max(0,Math.floor(ms/1000));
  if(s<5) return '刚刚收到';
  if(s<60) return s+' 秒前收到';
  return s<3600?Math.floor(s/60)+' 分钟前收到':Math.floor(s/3600)+' 小时前收到';
}

export function statusLevel(s:string){
 if(s==='down'||s==='stale')return 'bad';
 if(s==='attention')return 'warn';
 return s==='healthy'?'ok':s==='loading'?'none':'wait';
}
export const parseSelection=selectionFor;
export function selectionQuery(s:Selection){return s.range==='7d'?'':new URLSearchParams(Object.entries(s)).toString()}
export function correctRange(from:string,to:string,today:string,edited:'from'|'to'){
 return alignDates(from,to,edited,edited==='from'?from:to,today);
}
export function formatAge(ms:number){
 const minutes=Math.floor(ms/60000);
 return minutes<1?'刚刚':minutes<60?minutes+' 分钟前':Math.floor(minutes/60)+' 小时前';
}
export function heartbeatState({serverTime,receivedAt,loadedAt,now}:{serverTime:number;receivedAt:number|null;loadedAt:number;now:number}){
 const elapsed=Math.max(0,now-loadedAt),time=serverTime+elapsed;
 const page=PAGE_STALE_MS+1-elapsed, collector=receivedAt===null?Infinity:180001-(time-receivedAt);
 const reason=collector<=0?'collector':page<=0?'page':null;
 const nextChangeIn=Math.min(page>0?page:Infinity,collector>0?collector:Infinity,1800000-time%1800000);
 return {expired:reason!==null,reason,nextChangeIn};
}
