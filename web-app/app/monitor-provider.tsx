'use client';
import {createContext,useCallback,useContext,useEffect,useRef,useState} from 'react';
import {usePathname,useSearchParams} from 'next/navigation';
import type {Packet,Sample} from '../shared/agent-monitor';
import {beijingDay,type UsageHistoryResult} from '../shared/usage-history-client';
import {selectionFor,snapshotState,PAGE_STALE_MS,type Selection} from '../shared/monitor-view';

type Snapshot={serverTime:number;receivedAt:number|null;freshness:string;packet:Packet|null;history:Sample[]};
function usePolling<T>(url:string,interval:number,enabled=true) {
  const [record,setRecord]=useState<{url:string;data:T;at:number}|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(false);
  const last=useRef({url:'',at:0});
  const pending=useRef<{url:string;controller:AbortController;task:Promise<boolean>}|null>(null);
  const refresh=useCallback(()=>{
    if(!enabled) return Promise.resolve(true);
    if(pending.current?.url===url) return pending.current.task;
    pending.current?.controller.abort();
    const controller=new AbortController();
    setBusy(true);
    const task=(async()=>{
      try {
        const response=await fetch(url,{cache:'no-store',signal:controller.signal,redirect:'error'});
        if(response.status===401) window.location.assign('/login');
        if(!response.ok) throw Error('request_failed');
        const data:T=await response.json();
        if(controller.signal.aborted) return false;
        const at=Date.now();
        last.current={url,at};setRecord({url,data,at});setError(false);
        return true;
      } catch {
        if(!controller.signal.aborted) setError(true);
        return false;
      } finally {
        if(!controller.signal.aborted){pending.current=null;setBusy(false);}
      }
    })();
    pending.current={url,controller,task};
    return task;
  },[url,enabled]);
  useEffect(()=>{
    if(!enabled){setBusy(false);return;}
    const age=()=>Date.now()-last.current.at;
    if(last.current.url!==url||age()>=interval) void refresh();
    const timer=setInterval(()=>{if(!document.hidden) void refresh();},interval);
    const visible=()=>{if(!document.hidden&&age()>15000) void refresh();};
    const online=()=>void refresh();
    window.addEventListener('online',online);document.addEventListener('visibilitychange',visible);
    return ()=>{
      clearInterval(timer);window.removeEventListener('online',online);
      document.removeEventListener('visibilitychange',visible);
      pending.current?.controller.abort();pending.current=null;
    };
  },[enabled,url,interval,refresh]);
  return {result:record?.data??null,at:record?.at??0,busy,error,refresh};
}
function useMonitorData(){
  const pathname=usePathname(),params=useSearchParams();
  const selection=selectionFor(params,beijingDay());
  const query=new URLSearchParams(Object.entries(selection)).toString();
  const status=usePolling<Snapshot>('/api/status',30000);
  const history=usePolling<UsageHistoryResult>('/api/usage?'+query,60000,pathname!=='/access');
  const setSelection=useCallback((next:Selection)=>{
    const url=new URL(window.location.href);
    for(const key of ['range','from','to']) url.searchParams.delete(key);
    for(const [key,value] of Object.entries(next)) url.searchParams.set(key,value);
    window.history.replaceState(null,'',url);
  },[]);
  const suffix=selection.range==='7d'?'':'?'+query;
  const costs={...history,selection,setSelection};
  return {status,costs,suffix};
}
const MonitorContext=createContext<ReturnType<typeof useMonitorData>|null>(null);
export function MonitorProvider({children}:{children:React.ReactNode}){
  const value=useMonitorData();
  return <MonitorContext.Provider value={value}>{children}</MonitorContext.Provider>;
}
export function useMonitor(){
  const value=useContext(MonitorContext);
  if(!value) throw Error('MonitorProvider required');
  return value;
}
export type Costs=ReturnType<typeof useMonitor>['costs'];

// Schedule a render at state boundaries. The second-by-second text has its own clock.
export function useSnapshotTime(data:Snapshot|null,loadedAt:number) {
  const [tick,setTick]=useState(0);
  const state=snapshotState(data,loadedAt,Date.now());
  useEffect(()=>{
    if(!data || state.pageStale) return;
    const timer=setTimeout(()=>setTick(n=>n+1),Math.max(1,Math.min(
      PAGE_STALE_MS-(Date.now()-loadedAt),1800000-(state.now%1800000)
    ))+1);
    return ()=>clearTimeout(timer);
  },[data,loadedAt,state.pageStale,state.now,tick]);
  return state;
}
