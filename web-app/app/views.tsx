'use client';
import {useEffect,useMemo,useRef,useState} from 'react';
import AgentCard from './agent-card';
import CostTable from './cost-table';
import ResourcePanel from './resource-panel';
import AccessPanel from './access-panel';
import {UsageFilter} from './usage-filter';
import {AGENTS,useMonitor} from './monitor-provider';
import {Segmented,reducedMotion,usePresence} from './motion';

function Legend(){
 return <ul className="legend" aria-label="色带图例">
  {[['ok','正常'],['wait','待验证'],['warn','需关注'],['down','离线 / 过期'],['gap','无心跳']].map(([k,l])=><li key={k}><i className={'lv-'+k}/>{l}</li>)}
 </ul>;
}

function Cards({ids,variant}:{ids:readonly string[];variant:'compact'|'full'}){
 const m=useMonitor();
 const items=useMemo(()=>AGENTS.filter(a=>ids.includes(a.id)).map(a=>({key:a.id,meta:a})),[ids]);
 const list=usePresence(items,200);
 return <ol className={'lanes'+(m.expiredReason==='page'?' old':'')}>
  {list.map(({item,state})=><AgentCard key={item.key} variant={variant} meta={item.meta} enter={state==='enter'} leaving={state==='leave'}
   agent={m.data?.packet?.agents.find(a=>a.id===item.key)} status={m.status(item.key)} history={m.data?.history??[]} historyNow={m.serverNow}
   archive={m.costs.result?.agents[item.key as keyof NonNullable<typeof m.costs.result>['agents']]??undefined} range={m.costs.result??undefined}/>)}
 </ol>;
}

export function OverviewView(){
 return <>
  <ResourcePanel/>
  <section className="board" aria-labelledby="board-title">
   <div className="sectionHead"><h2 id="board-title">Agent 状态</h2><p>色带每格半小时，显示该时段最差的状态。指到色带上可看具体时段。</p><Legend/></div>
   <Cards ids={AGENTS.map(a=>a.id)} variant="compact"/>
  </section>
  <section className="costs" aria-labelledby="cost-title">
   <div className="sectionHead"><h2 id="cost-title">API 费用</h2><p>按调用时保存的价格估算，以服务商账单为准。</p></div>
   <UsageFilter/>
   <CostTable/>
  </section>
 </>;
}

type Filter='all'|'needs'|'wait';
const NEEDS=['attention','down','stale'],WAIT=['limited','missing','unknown'];
export function AgentsView(){
 const m=useMonitor();
 const[filter,setFilter]=useState<Filter>('all');
 const statuses=AGENTS.map(a=>({id:a.id,s:m.status(a.id)}));
 const needs=statuses.filter(x=>NEEDS.includes(x.s)).length,wait=statuses.filter(x=>WAIT.includes(x.s)).length;
 // A filter that no longer matches anything quietly returns to "all" instead of showing an empty page.
 useEffect(()=>{if(filter==='needs'&&!needs||filter==='wait'&&!wait)setFilter('all');},[filter,needs,wait]);
 const ids=useMemo(()=>statuses.filter(x=>filter==='all'||(filter==='needs'?NEEDS:WAIT).includes(x.s)).map(x=>x.id),[filter,statuses.map(x=>x.s).join()]); // eslint-disable-line react-hooks/exhaustive-deps

 // Arriving from a link (or pressing one here) scrolls the card into view and briefly marks it.
 const handled=useRef(0);
 useEffect(()=>{
  const fromHash=window.location.hash.slice(1);
  const target=m.locate&&m.locate.n!==handled.current?m.locate:fromHash&&!handled.current?{id:fromHash,n:-1}:null;
  if(!target||!AGENTS.some(a=>a.id===target.id))return;
  setFilter('all');
  const go=()=>{handled.current=target.n;const el=document.getElementById('agent-'+target.id);if(!el)return;
   el.scrollIntoView({behavior:reducedMotion()?'auto':'smooth',block:'center'});
   el.classList.remove('located');void el.offsetWidth;el.classList.add('located');
   t=setTimeout(()=>el.classList.remove('located'),1800);};
  let t:ReturnType<typeof setTimeout>|undefined;
  const raf=requestAnimationFrame(()=>requestAnimationFrame(go));
  return()=>{cancelAnimationFrame(raf);clearTimeout(t);};
 },[m.locate]);

 const options=[{key:'all' as Filter,label:<>全部 <b>{AGENTS.length}</b></>},...(needs?[{key:'needs' as Filter,label:<>需处理 <b>{needs}</b></>}]:[]),...(wait?[{key:'wait' as Filter,label:<>等待验证 <b>{wait}</b></>}]:[])];
 return <section className="board" aria-labelledby="board-title">
  <div className="sectionHead"><h2 id="board-title">Agent 详情</h2><p>色带每格半小时，显示该时段最差的状态。</p><Legend/></div>
  <div className="tools">
   {needs+wait>0&&<Segmented label="按状态筛选" options={options} value={filter} onChange={setFilter} className="filterSeg"/>}
   <UsageFilter label/>
  </div>
  <Cards ids={ids} variant="full"/>
 </section>;
}

export function AccessView(){return <AccessPanel/>}
