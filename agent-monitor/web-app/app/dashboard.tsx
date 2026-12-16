'use client';
import {useSearchParams} from 'next/navigation';
import {agentFilter} from '../shared/navigation';
import Link from 'next/link';
import AgentCard,{type AgentMeta} from './agent-card';
import CostTable from './cost-table';
import {UsageFilter} from './usage-filter';
import AccessPanel from './access-panel';
import ResourcePanel from './resource-panel';
import {useEffect,useState} from 'react';
import {RefreshCw} from './icons';
import {verdictParts,heartbeatLabel,rangeLabel} from '../shared/monitor-view';
import {useMonitor,useSnapshotTime} from './monitor-provider';
import {FreshnessMeta,Fold} from './components/motion-ui';
const META:AgentMeta[]=[
 {id:'consumer',name:'消费日报',tag:'资讯采集与日报',scope:'日报时间未上报'},
 {id:'project',name:'项目管理',tag:'进度跟踪与提醒',scope:'项目进度、到期提醒、每日汇总'},
 {id:'contract',name:'合同审阅',tag:'合同解析与审阅',scope:'接收文件、风险分析、审阅回执'},
 {id:'meeting',name:'会议纪要',tag:'纪要整理与事项汇总',scope:'纪要回复模式未上报'},
];
const stamp=(t:number|null|undefined)=>t?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(t):'暂无记录';
const WARN=['down','stale','attention'];

function RefreshButton({access}:{access:boolean}){
  const {status,costs}=useMonitor(),[phase,setPhase]=useState<'idle'|'pending'|'done'>('idle');
  useEffect(()=>{if(phase==='done'){const t=setTimeout(()=>setPhase('idle'),1400);return ()=>clearTimeout(t);}},[phase]);
  const busy=phase==='pending'||status.busy||(!access&&costs.busy);
  async function refresh(){
    setPhase('pending');
    const [ok,usageOk]=await Promise.all([status.refresh(),access?true:costs.refresh(),new Promise(r=>setTimeout(r,360))]);
    setPhase(ok&&usageOk?'done':'idle');
  }
  const failed=status.error||(!access&&costs.error);
  const done=phase==='done'&&!busy&&!failed;
  return <button className="refresh" data-done={done} aria-label={access?'刷新状态':'刷新状态和费用'} disabled={phase==='pending'} onClick={refresh}>
    {done?<span aria-hidden="true">✓</span>:<RefreshCw size={15} className={busy?'spin':''}/>}
    <span aria-live="polite">{busy?'刷新中':failed?'重试':done?'已更新':'刷新'}</span></button>;
}
export default function Dashboard({view='overview'}:{view?:'overview'|'agents'|'access'}){
  const {status,costs,suffix}=useMonitor(),data=status.result;
  const {now,expired,pageStale}=useSnapshotTime(data,status.at);
  const params=useSearchParams(),filter=agentFilter(params.get('filter'));
  function setFilter(key:string){
   if(view!=='agents')return;
   const url=new URL(location.href);
   if(key==='all')url.searchParams.delete('filter');else url.searchParams.set('filter',key);
   url.hash='';window.history.replaceState(null,'',url);
  }
  const access=view==='access',detail=view==='agents';
  const pageTitle=access?'接入与权限':detail?'全部 Agent':'运行总览';
  const all=data?.packet?.agents;
  const state=(id:string)=>!data?(status.error?'unknown':'loading'):!data.packet?'missing':expired?'stale':all?.find(a=>a.id===id)?.health??'missing';
  const category=(id:string)=>WARN.includes(state(id))?'attention':state(id)==='healthy'?'healthy':'wait';
  const groups=[['all','全部',META.length],['healthy','正常',META.filter(m=>category(m.id)==='healthy').length],['attention','需处理',META.filter(m=>category(m.id)==='attention').length],['wait','等待验证',META.filter(m=>category(m.id)==='wait').length]] as const;
  const activeFilter=filter;
  const pulse=heartbeatLabel(!!data,!!data?.receivedAt,expired,pageStale,status.error);
  const verdict=verdictParts({hasData:!!data,error:status.error,hasPacket:!!data?.packet,expired,pageStale,agents:META.map(m=>({id:m.id,name:m.name,status:state(m.id)}))});
  function target(id:string){return '/agents'+suffix+'#'+id;}
  function highlight(){
    const el=document.getElementById(location.hash.slice(1));
    if(!el?.classList.contains('lane')) return;
    el.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
    el.focus({preventScroll:true});
    el.getAnimations().filter(a=>a.id==='locate').forEach(a=>a.cancel());
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches) el.animate([{outlineColor:'var(--accent)'},{outlineColor:'transparent'}],{id:'locate',duration:1200});
  }
  useEffect(()=>{
    if(!detail) return;
    const frame=requestAnimationFrame(highlight);
    window.addEventListener('hashchange',highlight);
    return ()=>{cancelAnimationFrame(frame);window.removeEventListener('hashchange',highlight);};
  },[detail]);
  const linkedVerdict=verdict.segments.map((part,i)=>{
    if('text' in part) return <span key={i} className={part.text.startsWith('，其余 ')?'verdictCount':undefined}>{part.text}</span>;
    return <Link key={i} href={target(part.agent)} onClick={()=>{setFilter('all');if(detail)requestAnimationFrame(highlight);}}>{part.name}</Link>;
  });
  const title=rangeLabel(costs.result??costs.selection);
  return <main className="monitorPage">
    <section className={'verdict tone-'+(access?'none':verdict.tone)}>
      <div className="verdictHead"><div><h1 className="visually-hidden">{pageTitle}</h1><p className="verdictText">{access?'采集器与访问权限':linkedVerdict}</p></div><RefreshButton access={access}/></div>
      {!access&&<div className="pulseLine"><i className={'pulse '+(!data?.receivedAt?'':expired?'off':pageStale?'':'on')}/>
        <b>{pulse}</b>
        {!!data?.receivedAt&&<><FreshnessMeta received={data.receivedAt} offset={data.serverTime-status.at}/><span className="muted">{stamp(data.receivedAt)} · 每 60 秒上报</span></>}
      </div>}
      {pageStale&&!access&&<p className="verdictHint">最近同步 {stamp(data?.serverTime)} · 可手动刷新。</p>}
      {expired&&!pageStale&&!access&&<p className="verdictHint">请检查服务器网络及采集器最近一次上报。</p>}
      <Fold open={status.error}><div className="alert" role={status.error?'alert':undefined}>{data?'状态刷新失败，目前显示上次记录。':'暂时读不到运行状态。'} <button className="linkBtn" onClick={()=>void status.refresh()}>重试</button></div></Fold>
    </section>
    {access?<AccessPanel label={pulse} tone={expired?'bad':data?.receivedAt&&!pageStale?'ok':''} syncedAt={stamp(data?.serverTime)} pageStale={pageStale} receivedAt={stamp(data?.receivedAt)} agents={META.map(m=>({name:m.name,readable:all?.find(a=>a.id===m.id)?.dataReadable??null}))}/>:<>
      {!detail&&<ResourcePanel resources={data?.packet?.resources} stale={expired} pageStale={pageStale} error={status.error} loading={!data&&!status.error}/>}
      <section className="board" aria-labelledby="board-title">
        <div className="sectionHead"><h2 id="board-title">{detail?'Agent 详情':'Agent 状态'}</h2><div className="legend">{[['ok','正常'],['wait','待验证'],['warn','关注'],['down','离线'],['gap','无心跳']].map(([key,label])=><span key={key}><i style={{background:'var(--f-'+key+')'}}/>{label}</span>)}</div></div>
        {detail&&<div className="agentTools">
        {!!all&&<div className="filters" aria-label="状态筛选">{groups.map(([key,label,n])=><button key={key} aria-pressed={activeFilter===key} onClick={()=>setFilter(key)}>{label} {n}</button>)}</div>}
        <UsageFilter costs={costs} showLabel/>
        </div>}
        <ol className={detail?'lanes':'lanes compactGrid'}>{META.filter(m=>!detail||activeFilter==='all'||category(m.id)===activeFilter).map(meta=>
          <AgentCard key={meta.id} href={target(meta.id)} costTitle={title} variant={detail?'full':'compact'} meta={meta} agent={all?.find(a=>a.id===meta.id)}
            currentAvailable={!status.error&&!pageStale&&!expired&&!!data?.receivedAt&&now-data.receivedAt<=180000} status={state(meta.id)} pageStale={pageStale} history={data?.history??[]} historyNow={now} archive={costs.result?.agents[meta.id as keyof typeof costs.result.agents]}
            range={costs.result??undefined} usageBusy={costs.busy} usageError={costs.error}/>)}</ol>
        {detail&&all&&groups.some(([k,,n])=>k===filter&&!n)&&<p role="status">当前筛选没有匹配项。<button className="linkBtn" onClick={()=>setFilter('all')}>清除筛选</button></p>}
      </section>
      {!detail&&<section className="costs"><div className="costHead"><h2>API 费用</h2><UsageFilter costs={costs}/></div><CostTable meta={META} costs={costs}/></section>}
    </>}
    <footer><span>北京时间 · 状态每 30 秒{!access?'、费用每 60 秒':''}刷新</span>{!access&&<Link href={'/access'+suffix}>接入与权限 ↗</Link>}</footer>
  </main>;
}
