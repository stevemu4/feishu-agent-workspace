import {useId,useRef,useState,type MouseEvent} from 'react';
import type {Agent,Sample} from '../shared/agent-monitor';
import {HISTORY_BUCKET_MS as bucketMs,issueGuide,issueStatus,type HistoryState} from '../shared/history-alerts';
import {labels} from '../shared/monitor-view';
import {beijingDay} from '../shared/usage-history-client';

const clock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false});
function slotTime(start:number,now:number){
 const at=start*bucketMs;
 return (beijingDay(at)<beijingDay(now)?'昨天 ':'')+clock.format(at)+'–'+clock.format(at+bucketMs);
}
function Details({state,name,agent}:{state:HistoryState;name:string;agent?:Agent}){
 const missing=!state.issues||state.legacy||state.incomplete;
 return <>
   {state.issues?.map((row,i)=>{
     const status=issueStatus(row,agent);
     const subject=row.kind==='project'?row.project+' · '+row.date+' 日报':row.kind==='system'?name:
       row.label+(row.ref?' · 编号 '+row.ref:'')+(row.at?' · '+new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).format(row.at):'');
     return <div className="ribbonIssue" key={i}><strong>{subject}</strong><p>当时：{issueGuide(row)[0]}</p>
       <p>{status.text}</p>{status.action&&<p>{status.action}</p>}</div>;
   })}
   {missing&&<div className="ribbonIssue">
     {(!state.issues||state.legacy)&&<p>这段时间的旧记录只保存了告警状态，没有保存具体对象和原因。</p>}
     {state.incomplete&&<p>这个时段采集到的告警明细不完整。</p>}
     <p>{agent?.dataReadable&&agent.running&&agent.attention===0&&agent.health==='healthy'?'当前运行正常，待处理 0 项。无法核实当时的处理结果。':
       '现有记录无法判断缺少明细的告警是否仍需处理。请按这个时段核对 '+name+' 的运行记录。'}</p>
   </div>}
 </>;
}
type Props={history:Sample[];now:number;id:string;name:string;agent?:Agent;currentAvailable:boolean;pageStale:boolean};
export default function Ribbon({history,now,id,name,agent,currentAvailable,pageStale}:Props){
 const last=Math.floor(now/bucketMs),first=last-47;
 const [pinned,pin]=useState<number|null>(null),[hover,highlight]=useState<number|null>(null);
 const track=useRef<HTMLDivElement>(null),detailId=useId();
 const slots=new Map(history.map(s=>[Math.floor(s.at/bucketMs),s.states.find(a=>a.id===id)]));
 const fixed=pinned!==null&&pinned>=first&&pinned<=last?pinned:null;
 const selected=fixed??hover;
 const selectedState=selected===null?undefined:slots.get(selected);
 const reading=selected!==null&&now?slotTime(selected,now)+' · '+(selectedState?labels[selectedState.health]:'无心跳'):'';
 const expanded=fixed!==null&&(selectedState?.health==='attention'||selectedState?.health==='down');
 function position(e:MouseEvent<HTMLDivElement>){
   const slot=(e.target as HTMLElement).dataset.slot;
   if(slot!==undefined)return Number(slot);
   const rect=e.currentTarget.getBoundingClientRect();
   return first+Math.max(0,Math.min(47,Math.floor((e.clientX-rect.left)/rect.width*48)));
 }
 function close(){pin(null);highlight(null);}
 return <div className="ribbonWrap">
   <div ref={track} className="ribbon" role="slider" tabIndex={0}
     aria-label={name+' 最近 24 小时状态，点击告警格或用左右键查看详情'} aria-valuemin={1} aria-valuemax={48}
     aria-valuenow={(selected??last)-first+1} aria-valuetext={reading||'最近半小时'} aria-controls={expanded?detailId:undefined}
     onMouseMove={e=>highlight(position(e))} onMouseLeave={()=>highlight(null)} onClick={e=>pin(position(e))}
     onKeyDown={e=>{
       if(e.key==='Escape'){close();return;}
       const current=fixed??last;
       const target:Record<string,number>={ArrowLeft:current-1,ArrowRight:current+1,Home:first,End:last,Enter:current,' ':current};
       if(Object.hasOwn(target,e.key)){e.preventDefault();pin(Math.max(first,Math.min(last,target[e.key])));}
     }}>
     {Array.from({length:48},(_,i)=>{
       const slot=first+i;
       return <i key={slot} data-slot={slot} className={slots.get(slot)?.health??'gap'}
         data-distance={selected===null?undefined:Math.min(2,Math.abs(slot-selected))}/>;
     })}
   </div>
   <div className="ribbonScale">{reading?<b>{reading}</b>:<><span>24 小时前</span><span>{[...slots.values()].some(s=>s?.health==='attention'||s?.health==='down')?'点告警格看详情':'12 小时前'}</span><span>{pageStale?'上次同步':'现在'}</span></>}</div>
   {!!now&&<details className="slotList"><summary>按时段查看异常和采集空档</summary>
     {Array.from({length:48},(_,i)=>last-i).filter(n=>slots.get(n)?.health!=='healthy').map(n=>{
       const item=slots.get(n);
       return <button type="button" key={n} aria-pressed={n===fixed} onClick={()=>{pin(n);track.current?.focus();}}>
        {slotTime(n,now)} · {item?labels[item.health]:'无心跳'}</button>;
     })}
     {Array.from({length:48},(_,i)=>slots.get(last-i)).every(v=>v?.health==='healthy')&&<p>48 个时段均为正常。</p>}
   </details>}
   {expanded&&selectedState&&<section id={detailId} className="ribbonDetails" aria-label={name+' 历史告警详情'}>
     <button type="button" onClick={()=>{close();track.current?.focus();}}>收起详情</button>
     <Details state={selectedState} name={name} agent={currentAvailable?agent:undefined}/>
   </section>}
 </div>;
}
