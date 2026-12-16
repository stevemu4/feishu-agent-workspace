'use client';
import {useEffect,useId,useRef,useState,type ReactNode} from 'react';
import {ChevronDown} from '../icons';
import {relativeAge} from '../../shared/monitor-view';

export function FreshnessMeta({received,offset}:{received:number;offset:number}){
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return ()=>clearInterval(timer);},[]);
  return <span>{relativeAge(now+offset-received)}</span>;
}
export function AnimatedNumber({value}:{value:number}){
  const [shown,setShown]=useState(value),current=useRef(value);
  useEffect(()=>{
    if(window.matchMedia('(prefers-reduced-motion: reduce)').matches||value===current.current){
      current.current=value;setShown(value);return;
    }
    const from=current.current,start=performance.now();let frame=0;
    function step(now:number){
      const t=Math.min(1,(now-start)/320);
      current.current=value+(from-value)*(1-t)**3;setShown(current.current);
      if(t<1) frame=requestAnimationFrame(step);
    }
    frame=requestAnimationFrame(step);return ()=>cancelAnimationFrame(frame);
  },[value]);
  return <>{shown.toFixed(1)}%</>;
}
export function Fold({open,id,children}:{open:boolean;id?:string;children:ReactNode}){
  return <div id={id} className="fold" data-open={open} inert={!open}><div><div>{children}</div></div></div>;
}
export function Disclosure({title,storeKey,children}:{title:string;storeKey:string;children:ReactNode}){
  const id=useId(),[open,setOpen]=useState(false);
  useEffect(()=>{try{setOpen(sessionStorage.getItem('ops.fold.'+storeKey)==='1');}catch{}},[storeKey]);
  function toggle(){setOpen(!open);try{sessionStorage.setItem('ops.fold.'+storeKey,open?'0':'1');}catch{}}
  return <div className="disclosure"><button aria-expanded={open} aria-controls={id} onClick={toggle}>{title}<ChevronDown size={15}/></button>
    <Fold open={open} id={id}>{children}</Fold></div>;
}
export function InlineLogout(){
  const [confirm,setConfirm]=useState(false),root=useRef<HTMLFormElement>(null),trigger=useRef<HTMLButtonElement>(null),cancel=useRef<HTMLButtonElement>(null);
  function close(){setConfirm(false);requestAnimationFrame(()=>trigger.current?.focus());}
  useEffect(()=>{
    if(!confirm) return;
    cancel.current?.focus();
    const timer=setTimeout(()=>{if(root.current?.contains(document.activeElement))close();else setConfirm(false);},3500);
    const outside=(e:PointerEvent)=>{if(!root.current?.contains(e.target as Node)) setConfirm(false);};
    const key=(e:KeyboardEvent)=>{if(e.key==='Escape') close();};
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',key);
    return ()=>{clearTimeout(timer);document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',key);};
  },[confirm]);
  return <form ref={root} action="/api/logout" method="post" className="logout">{confirm?<><button key="yes" type="submit">确认退出</button><button ref={cancel} type="button" onClick={close}>取消</button></>:
    <button key="open" ref={trigger} type="button" onClick={()=>setConfirm(true)}>退出</button>}</form>;
}
