'use client';
// Shared motion primitives. Every moving thing in the app goes through one of these, so the same kind of
// change always uses the same curve and duration (tokens live in globals.css under .agentOps).
import {useEffect,useId,useLayoutEffect,useRef,useState,type ReactNode,type RefObject} from 'react';
import {ChevronDown} from './icons';

export const reducedMotion=()=>typeof window!=='undefined'&&!!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const useIsoLayout=typeof window==='undefined'?useEffect:useLayoutEffect;

// Content that changes value fades in where it stands. Keyed by value, so it only moves when it really
// changes; the very first value just appears (the arrival of data is the parent's job).
export function Changing({value,children,className}:{value:string|number;children:ReactNode;className?:string}){
 const prev=useRef(value),changed=useRef(false);
 if(prev.current!==value){changed.current=true;prev.current=value;}
 return <span key={String(value)} className={'swap'+(changed.current?' swapIn':'')+(className?' '+className:'')}>{children}</span>;
}

// Numbers glide from old to new value and can be re-targeted mid-flight without a jump.
export function AnimatedNumber({value,format,duration=320}:{value:number;format:(n:number)=>string;duration?:number}){
 const[shown,setShown]=useState(value);const cur=useRef(value);
 useEffect(()=>{
  if(reducedMotion()||cur.current===value){cur.current=value;setShown(value);return;}
  const from=cur.current,start=performance.now();let raf=0;
  const step=(t:number)=>{const p=Math.min(1,(t-start)/duration),e=1-Math.pow(1-p,3);cur.current=from+(value-from)*e;setShown(cur.current);if(p<1)raf=requestAnimationFrame(step);};
  raf=requestAnimationFrame(step);return()=>cancelAnimationFrame(raf);
 },[value,duration]);
 return <>{format(shown)}</>;
}

// Height reveal via grid rows: interruptible (CSS transition reverses from where it is), no fixed max-height.
export function Collapse({open,children,id,className}:{open:boolean;children:ReactNode;id?:string;className?:string}){
 return <div id={id} className={'collapse'+(open?' open':'')+(className?' '+className:'')} inert={!open}><div className="collapseInner">{children}</div></div>;
}
export function Disclosure({label,open,onToggle,children}:{label:ReactNode;open:boolean;onToggle:()=>void;children:ReactNode}){
 const id=useId();
 return <div className="disclosure">
  <button type="button" className="disclosureBtn" aria-expanded={open} aria-controls={id} onClick={onToggle}><span>{label}</span><ChevronDown size={14} className="chev"/></button>
  <Collapse open={open} id={id}>{children}</Collapse>
 </div>;
}

// Indicator that slides between options (nav underline, segmented pill). First placement is instant;
// later moves glide, and a second click mid-move simply re-targets the same transition.
export function useIndicator(container:RefObject<HTMLElement|null>,activeKey:string|null){
 const[box,setBox]=useState<{x:number;w:number;ready:boolean}|null>(null);
 const placed=useRef(false);
 useIsoLayout(()=>{
  const el=container.current;if(!el)return;
  const measure=()=>{const t=activeKey?el.querySelector<HTMLElement>(`[data-key="${CSS.escape(activeKey)}"]`):null;
   if(!t){setBox(null);placed.current=false;return;}
   setBox({x:t.offsetLeft,w:t.offsetWidth,ready:placed.current});placed.current=true;};
  measure();const ro=new ResizeObserver(measure);ro.observe(el);
  void document.fonts?.ready.then(measure);
  return()=>ro.disconnect();
 },[activeKey,container]);
 return box;
}

// Segmented control used for every "pick one of a few" choice in the app.
export function Segmented<T extends string>({options,value,onChange,label,className}:{options:{key:T;label:ReactNode}[];value:T|null;onChange:(v:T)=>void;label:string;className?:string}){
 const ref=useRef<HTMLDivElement>(null);const box=useIndicator(ref,value);
 return <div ref={ref} className={'segmented'+(className?' '+className:'')} role="group" aria-label={label}>
  {box&&<span className={'segPill'+(box.ready?' glide':'')} aria-hidden="true" style={{transform:`translateX(${box.x}px)`,width:box.w}}/>}
  {options.map(o=><button type="button" key={o.key} data-key={o.key} aria-pressed={value===o.key} onClick={()=>onChange(o.key)}>{o.label}</button>)}
 </div>;
}

// Keeps removed list items on screen briefly so they can leave instead of vanishing.
export function usePresence<T extends {key:string}>(items:T[],ms=180){
 const[list,setList]=useState(()=>items.map(i=>({item:i,state:'idle' as 'idle'|'enter'|'leave'})));
 const first=useRef(true);
 useEffect(()=>{
  if(first.current){first.current=false;return;}
  const keys=new Set(items.map(i=>i.key));
  setList(prev=>{
   const prevKeys=new Set(prev.map(p=>p.item.key));
   const next:typeof prev=[];
   // Preserve the canonical order of `items`, slotting leaving rows back where they were.
   let pi=0;
   for(const it of items){
    while(pi<prev.length&&!keys.has(prev[pi].item.key)){next.push({...prev[pi],state:'leave'});pi++;}
    if(pi<prev.length&&prev[pi].item.key===it.key)pi++;
    next.push({item:it,state:prevKeys.has(it.key)?'idle':'enter'});
   }
   while(pi<prev.length){if(!keys.has(prev[pi].item.key))next.push({...prev[pi],state:'leave'});pi++;}
   return next;
  });
  const t=setTimeout(()=>setList(l=>l.filter(x=>x.state!=='leave')),reducedMotion()?0:ms);
  return()=>clearTimeout(t);
 },[items,ms]);
 return list;
}
