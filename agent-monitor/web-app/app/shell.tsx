'use client';
import Link from 'next/link';
import {useCallback,useEffect,useRef,useState,type ReactNode} from 'react';
import {Activity,Check,LockKeyhole,RefreshCw} from './icons';
import {AGENTS,MonitorProvider,useMonitor} from './monitor-provider';
import {Changing,Collapse,useIndicator} from './motion';
import {formatAge,verdictParts} from '../shared/monitor-view';

const NAV=[{href:'/',label:'运行总览'},{href:'/agents',label:'全部 Agent'},{href:'/access',label:'接入与权限'}];
const clock=(t:number)=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(t);
const stamp=(t:number)=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(t);

export default function Shell({children}:{children:ReactNode}){
 return <MonitorProvider><Frame>{children}</Frame></MonitorProvider>;
}

function Frame({children}:{children:ReactNode}){
 const m=useMonitor();
 const navRef=useRef<HTMLElement>(null);
 const active=NAV.find(n=>n.href===m.pathname)?.href??null;
 const box=useIndicator(navRef,active);
 return <div className="agentOps">
  <header className="topbar">
   <Link className="brand" href="/" aria-label="Agent OPS 首页"><span className="brandmark"><Activity size={17}/></span>Agent OPS</Link>
   <nav ref={navRef} aria-label="页面">
    {NAV.map(n=><Link key={n.href} data-key={n.href} href={n.href} aria-current={active===n.href?'page':undefined}>{n.label}</Link>)}
    {box&&<span className={'navLine'+(box.ready?' glide':'')} aria-hidden="true" style={{transform:`translateX(${box.x}px) scaleX(${box.w})`}}/>}
   </nav>
   <div className="who"><LockKeyhole size={13}/><span>仅管理员可见</span><form action="/api/logout" method="post"><button type="submit">退出</button></form></div>
  </header>
  <main>
   <Verdict/>
   <div key={m.pathname} className="view">{children}</div>
   <footer>
    <span>北京时间 · 状态每 30 秒、费用每分钟自动刷新</span>
    {m.pathname!=='/access'&&<Link href="/access" className="footLink">数据范围与离线说明</Link>}
   </footer>
  </main>
 </div>;
}

function Verdict(){
 const m=useMonitor();const access=m.pathname==='/access';
 const agents=AGENTS.map(a=>({id:a.id,name:a.name,status:m.status(a.id)}));
 const v=verdictParts({hasData:!!m.data,error:m.statusError,hasPacket:!!m.data?.packet,expired:m.expired,expiredReason:m.expiredReason??undefined,syncedAt:m.loadedAt?clock(m.loadedAt):undefined,agents});
 const text=v.segments.map(s=>'text' in s?s.text:s.name).join('');
 const tone=access?'none':v.tone;
 const hint=access?null:!m.data?(m.statusError?'检查网络后点「重试」，或重新登录。':null)
  :!m.data.packet?'采集器每 60 秒上报一次，首次上报后这里会显示状态。'
  :m.expiredReason==='page'?'检查这台设备的网络，或重新登录；连接恢复后会自动刷新。'
  :m.expired?'服务器可能停机、断网，或采集器停止了。监控站不会主动发飞书告警。':null;
 return <section className={'verdict tone-'+tone} aria-live="polite">
  <div className="verdictHead">
   <h1 className="visually-hidden">{NAV.find(n=>n.href===m.pathname)?.label??'Agent OPS'}</h1>
   <p className="verdictText"><span className="toneMark" aria-hidden="true"/>
    <Changing value={access?'access':text}>{access?'采集器怎么接入、谁能看、上传了什么。':v.segments.map((s,i)=>'text' in s?<span key={i}>{s.text}</span>:<AgentLink key={i} id={s.agent} name={s.name}/>)}</Changing>
   </p>
   <RefreshButton/>
  </div>
  <Collapse open={!!hint}><p className="verdictHint">{hint}</p></Collapse>
  <Collapse open={m.statusError&&!!m.data}><p className="alert" role="alert">刚才那次刷新失败了，页面上是之前的记录，不能代表现在的状态。</p></Collapse>
  {!access&&<Pulse/>}
 </section>;
}

function AgentLink({id,name}:{id:string;name:string}){
 const m=useMonitor();
 return <Link className="nameLink" href={'/agents#'+id} onClick={()=>m.requestLocate(id)}>{name}</Link>;
}

// The only per-second-ish clock in the app, and it re-renders nothing but its own text.
function Pulse(){
 const m=useMonitor();const d=m.data;
 const[now,setNow]=useState(()=>Date.now());
 useEffect(()=>{const i=setInterval(()=>setNow(Date.now()),5000);return()=>clearInterval(i);},[]);
 const live=!!d?.receivedAt&&!m.expired;
 const age=d?.receivedAt?d.serverTime+Math.max(0,now-m.loadedAt)-d.receivedAt:null;
 const label=!d?'等待服务器响应':m.expiredReason==='page'?'页面连接中断':!d.receivedAt?'还没有心跳':live?'心跳正常':'心跳已过期';
 return <div className="pulseLine">
  <span className={'pulse '+(!d||m.expiredReason==='page'?'':live?'on':'off')} aria-hidden="true"/>
  <span><Changing value={label}>{label}</Changing>{age!==null&&<> · <Changing value={formatAge(age)}>{formatAge(age)}收到</Changing></>}</span>
  {d?.receivedAt&&<span className="muted" title={stamp(d.receivedAt)}>{clock(d.receivedAt)}</span>}
 </div>;
}

type Phase='idle'|'busy'|'done'|'failed';
function RefreshButton(){
 const m=useMonitor();const access=m.pathname==='/access';
 const[phase,setPhase]=useState<Phase>('idle');const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const run=useCallback(async()=>{
  clearTimeout(timer.current);setPhase('busy');const start=performance.now();
  const ok=(await Promise.all([m.refreshStatus(),access?Promise.resolve(true):m.costs.refresh()])).every(Boolean);
  // Long enough to be seen, short enough not to feel slow.
  const wait=Math.max(0,420-(performance.now()-start));if(wait)await new Promise(r=>setTimeout(r,wait));
  setPhase(ok?'done':'failed');
  if(ok)timer.current=setTimeout(()=>setPhase('idle'),1400);
 },[m,access]);
 useEffect(()=>()=>clearTimeout(timer.current),[]);
 // A later automatic success clears a stale "重试".
 useEffect(()=>{if(phase==='failed'&&!m.statusError)setPhase('idle');},[m.statusError]); // eslint-disable-line react-hooks/exhaustive-deps
 const label={idle:'刷新',busy:'刷新中',done:'已更新',failed:'重试'}[phase];
 return <button type="button" className={'refresh phase-'+phase} onClick={()=>void run()} disabled={phase==='busy'} aria-label={(access?'刷新状态':'刷新状态和费用')+(phase==='done'?'，已更新':phase==='failed'?'，上次失败':'')}>
  <span className="refreshIcon" aria-hidden="true"><RefreshCw size={15} className="ri spinIcon"/><Check size={15} className="ri tick"/></span>
  <span className="refreshLabel"><Changing value={label}>{label}</Changing></span>
 </button>;
}
