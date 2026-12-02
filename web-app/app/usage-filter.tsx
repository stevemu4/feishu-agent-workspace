'use client';
import {useEffect,useId,useRef,useState} from 'react';
import {beijingDay,shiftDay} from '../shared/usage-history-client';
import {alignDates} from '../shared/monitor-view';
import {Fold} from './components/motion-ui';
import type {Costs} from './monitor-provider';
const options=[['7d','近 7 天'],['30d','近 30 天'],['all','全部'],['custom','自选日期']] as const;
export function UsageFilter({costs,showLabel=false}:{costs:Costs;showLabel?:boolean}){
  const [today,setToday]=useState(beijingDay),[open,setOpen]=useState(false);
  const [dates,setDates]=useState({from:costs.selection.from??shiftDay(today,-6),to:costs.selection.to??today});
  const button=useRef<HTMLButtonElement>(null),id=useId();
  useEffect(()=>{
    const nextDay=Date.parse(today+'T16:00:00Z')+1;
    const timer=setTimeout(()=>setToday(beijingDay()),Math.max(1,nextDay-Date.now()));
    return ()=>clearTimeout(timer);
  },[today]);
  function toggle(){
    if(!open){
      const {range,from,to}=costs.selection;
      const earliest=Object.values(costs.result?.agents??{}).flatMap(a=>a?[a.availableFrom]:[]).sort()[0];
      const start=range==='all'&&earliest?earliest:shiftDay(today,range==='30d'?-29:-6);
      setDates({from:from??start,to:to??today});
    }
    setOpen(!open);
  }
  const active=open?'custom':costs.selection.range;
  return <div className="rangeBar" role="group" aria-label="费用统计时间" onKeyDown={e=>{if(e.key==='Escape'&&open){setOpen(false);button.current?.focus();}}}>
    {showLabel&&<span className="rangeLabel">费用周期</span>}
    <div className="segmented" style={{'--index':options.findIndex(([key])=>key===active)} as React.CSSProperties}>
      {options.map(([key,label])=>key==='custom'?<button key={key} ref={button} aria-pressed={active===key} aria-expanded={open} aria-controls={id} onClick={toggle}>{label}</button>:
        <button key={key} aria-pressed={active===key} onClick={()=>{setOpen(false);costs.setSelection({range:key});}}>{label}</button>)}
    </div>
    <p className="rangeStatus" role="status">{costs.error?<>费用读取失败。<button className="linkBtn" onClick={()=>void costs.refresh()}>重试</button></>:costs.busy?'正在更新费用…':''}
      {costs.result&&<> {costs.result.from??'最早记录'} 至 {costs.result.to} · 北京时间{costs.error||costs.busy?' · 显示上次结果':''}</>}</p>
    <Fold open={open} id={id}><form className="dateRange" onSubmit={e=>{e.preventDefault();if(dates.from&&dates.to){costs.setSelection({range:'custom',...dates});setOpen(false);button.current?.focus();}}}>
      {(['from','to'] as const).map(k=><label key={k}>{k==='from'?'从':'到'}<input type="date" required min="2000-01-01" max={today} value={dates[k]} onChange={e=>setDates(alignDates(dates.from,dates.to,k,e.target.value,today))}/></label>)}
      <button type="submit">查看</button></form></Fold>
  </div>;
}
