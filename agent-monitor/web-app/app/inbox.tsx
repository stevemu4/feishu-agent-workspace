'use client';
import Link from 'next/link';
import {useEffect,useRef,useState} from 'react';
import {useMonitor,useSnapshotTime} from './monitor-provider';
import {assistantStatus,deliveries,filterDeliveries,names,queues,type Owner,type Queue} from '../shared/delivery';
import {heartbeatLabel} from '../shared/monitor-view';
import {RefreshCw,Activity} from './icons';

const stamp=(time:number|null|undefined)=>time?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(time):'未上报';
const storage='monitor.later.v1';
export default function Inbox(){
 const {status,suffix}=useMonitor(),data=status.result;
 const {expired,pageStale}=useSnapshotTime(data,status.at);
 const [queue,setQueue]=useState<Queue>('attention'),[owner,setOwner]=useState<Owner|'all'>('all');
 const [search,setSearch]=useState(''),[selected,setSelected]=useState(''),[later,setLater]=useState<string[]>([]);
 const [notice,setNotice]=useState('');
 const input=useRef<HTMLInputElement>(null),detail=useRef<HTMLElement>(null);
 const rows=deliveries(data?.packet?.agents??[],later);
 const matches=filterDeliveries(rows,queue,owner,search);
 const selectedIndex=matches.findIndex(r=>r.key===selected);
 const entry=selected?matches[selectedIndex]:matches[0];
 const agent=data?.packet?.agents.find(a=>a.id===entry?.owner);
 const old=pageStale||expired||status.error;
 const pulse=heartbeatLabel(!!data,!!data?.receivedAt,expired,pageStale,status.error);
 useEffect(()=>{
  try{const items=JSON.parse(sessionStorage.getItem(storage)??'[]');if(Array.isArray(items))setLater(items.filter(k=>typeof k==='string'));}catch{setNotice('稍后核对仅在当前页面生效。');}
 },[]);
 function reset(){setSearch('');setOwner('all');setSelected('');setNotice('')}
 function choose(index:number){
  const next=matches[index];if(!next)return;
  setSelected(next.key);setNotice('');
  requestAnimationFrame(()=>{
   const row=document.getElementById('row-'+next.key);
   row?.scrollIntoView({block:'nearest'});
   if(matchMedia('(max-width:760px)').matches)detail.current?.scrollIntoView({block:'start'});
   detail.current?.focus({preventScroll:true});
  });
 }
 function move(step:number){
  const index=selectedIndex<0&&selected?(step>0?-1:0):Math.max(0,selectedIndex);
  if(matches.length)choose((index+step+matches.length)%matches.length);
 }
 useEffect(()=>{
  function key(e:KeyboardEvent){
   if(e.altKey||e.ctrlKey||e.metaKey||e.isComposing||e.target instanceof HTMLInputElement||e.target instanceof HTMLSelectElement)return;
   if(e.key==='/'){e.preventDefault();input.current?.focus()}
   if(e.key==='j'||e.key==='k'){e.preventDefault();move(e.key==='j'?1:-1)}
  }
  window.addEventListener('keydown',key);return ()=>window.removeEventListener('keydown',key);
 });
 function postpone(){
  if(!entry?.stable||old)return;
  const next=queue==='later'?later.filter(k=>k!==entry.key):[...later,entry.key].slice(-150);
  setLater(next);setSelected('');setNotice(queue==='later'?'已放回待核对。':'已移至稍后核对，仅本标签页生效，未改变业务状态。');
  try{sessionStorage.setItem(storage,JSON.stringify(next));}catch{setNotice('浏览器无法保存，仅在当前页面生效。')}
 }
 return <main className="workbench">
  <aside className="folders" aria-label="交付分类">
   <h1><Activity/>交付中心</h1>
   <div>{(Object.keys(queues) as Queue[]).map(q=><button key={q} aria-pressed={q===queue} onClick={()=>{reset();setQueue(q)}}>{queues[q]}<b>{data?.packet?rows.filter(v=>v.queue===q).length:'—'}</b></button>)}</div>
   <div className="assistants"><h2>按助手查看</h2>{(Object.keys(names) as Owner[]).map(id=><button key={id} aria-pressed={owner===id} onClick={()=>{reset();setOwner(owner===id?'all':id)}}>{names[id]}<b>{data?.packet?rows.filter(x=>x.owner===id&&x.queue===queue).length:'—'}</b></button>)}</div>
   <p>只读值守 · 北京时间<br/>每 30 秒检查一次<br/>条目数包含汇总记录</p>
  </aside>
  <div className="workspace">
   <div className="inboxTop"><h2>{queues[queue]}</h2><span className={old?'bad':''}>{pulse} · {stamp(data?.receivedAt)}</span>
    <button disabled={status.busy} onClick={()=>void status.refresh()}><RefreshCw size={15}/>{status.busy?'更新中':status.error?'重试':'刷新'}</button>
   </div>
   {old&&<div role="alert" className="wbAlert">{status.error?'读取失败。':pageStale?'页面已失去同步。':'采集心跳已过期。'}{data?'下方仅供查阅上次记录。':'请重试。'} <Link href={'/access'+suffix}>查看接入说明</Link></div>}
   {notice&&<div role="status" className="wbAlert">{notice}</div>}
   <div className="panes">
    <section className="queuePane" aria-label="交付列表">
     <div className="query">
      <input ref={input} value={search} type="search" aria-label="搜索交付" placeholder="搜索项目、助手或短编号" onChange={e=>{setSearch(e.target.value);setSelected('')}}/>
      <div><select value={owner} aria-label="筛选助手" onChange={e=>{setOwner(e.target.value as Owner|'all');setSelected('')}}><option value="all">全部助手</option>{Object.entries(names).map(([id,title])=><option key={id} value={id}>{title}</option>)}</select><small>{matches.length} 条</small>{(owner!=='all'||search)&&<button onClick={reset}>清除筛选</button>}</div>
     </div>
     {!matches.length&&<div className="nothing">{!data?status.error?'暂时无法读取任务':'正在获取任务…':!data.packet?'等待首次心跳':search||owner!=='all'?'未找到匹配记录':'当前分类暂无记录'}</div>}
     {matches.map((x,i)=><button id={'row-'+x.key} key={x.key} className="queueItem" aria-pressed={entry?.key===x.key} onClick={()=>choose(i)}>
       <span><b>{names[x.owner]}</b><small>{x.at?stamp(x.at):x.kind}</small></span><strong>{x.subject}</strong>
       <span><em>{x.reason}</em>{x.ref&&<code>{x.ref}</code>}</span>
     </button>)}
    </section>
    <section ref={detail} className="evidence" aria-label="核对依据" tabIndex={-1}>
     {entry&&agent?<><div className="wbTools"><span>{Math.max(0,selectedIndex)+1} / {matches.length}　<span className="shortcuts">J 下一条　K 上一条　/ 搜索</span></span>
       <div><button disabled={matches.length<2} onClick={()=>move(-1)}>上一条</button><button disabled={matches.length<2} onClick={()=>move(1)}>下一条</button></div></div>
      <article>
       <span className="wbKicker">{names[entry.owner]}　/　{entry.kind}{old?' · 历史快照':''}</span>
       <h2>{entry.subject}</h2><p className={'wbReason '+queue}>{entry.reason}</p>
       <dl><div><dt>记录时间</dt><dd>{stamp(entry.at)}</dd></div><div><dt>脱敏编号</dt><dd>{entry.ref||'未提供'}</dd></div>
         <div><dt>飞书连接</dt><dd>{old?'待更新':agent.connection==='connected'?'已连接':agent.connection==='disconnected'?'已断开':'待验证'}</dd></div>
         <div><dt>业务账本</dt><dd>{agent.dataReadable?'可读取':'不完整'}</dd></div></dl>
       <h3>下一步怎么核对</h3><p className="advice">{old?'请先恢复同步，再依据新快照核对原始记录。':entry.guidance}</p>
       <div className="wbActions">{entry.stable&&!old&&<button onClick={postpone}>{queue==='later'?'放回待核对':'稍后核对'}</button>}
        <Link href={'/agents'+suffix+'#'+entry.owner}>查看助手详情 ↗</Link></div>
      </article></>:!selected&&data?.packet&&!search&&owner==='all'?<article className="serviceSummary">
       <span className="wbKicker">最近采集　{stamp(data.receivedAt)}</span>
       <h2>{old?'等待最新状态':'四个助手的运行状态'}</h2>
       {(Object.keys(names) as Owner[]).map(id=>{
        const item=data.packet?.agents.find(a=>a.id===id);
        const label=assistantStatus(item,!!old);
        return <Link key={id} href={'/agents'+suffix+'#'+id}>
          <strong>{names[id]}</strong><span data-ready={label==='已连接'}>{label}</span>
          <small>{old?'上次快照':item?.dataReadable?'账本可读':'账本待查'}</small><span aria-hidden="true">↗</span>
        </Link>;
       })}
       <p className="advice">连接状态仅反映服务运行情况。核对具体任务时，请查看近期记录和原会话。</p>
      </article>:<div className="nothing">{selected?'这条记录已不在当前列表。请重新选择，不能据此认定已解决。':'请选择一条记录，查看核对依据与下一步。'}{selected&&<button onClick={()=>setSelected('')}>返回列表</button>}</div>}
      <p className="wbNote">近期记录展示每个助手最近一次业务处理时间和项目结项记录。实际送达与写表结果请在飞书原会话或原表核对。 <Link href={'/operations'+suffix}>运行与费用 ↗</Link></p>
    </section>
   </div>
  </div>
 </main>
}
