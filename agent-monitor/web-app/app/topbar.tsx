'use client';
import Link from 'next/link';
import {usePathname} from 'next/navigation';
import {useEffect,useState} from 'react';
import Brand from './components/brand';
import {InlineLogout} from './components/motion-ui';
import {useMonitor} from './monitor-provider';
const routes=[['/','交付中心'],['/operations','运行总览'],['/agents','全部 Agent'],['/access','接入与权限']];
export default function Topbar(){
  const pathname=usePathname(),{suffix}=useMonitor(),[theme,setTheme]=useState('system');
  useEffect(()=>setTheme(document.documentElement.dataset.theme??'system'),[]);
  function toggle(){
    const next=theme==='system'?'light':theme==='light'?'dark':'system';
    document.documentElement.dataset.theme=next;setTheme(next);
    try{localStorage.setItem('ops.theme',next);}catch{}
  }
  const themeName=theme==='system'?'系统':theme==='light'?'浅色':'深色';
  return <header className="topbar"><Link className="brand" href={'/'+suffix}><Brand/></Link>
    <nav aria-label="页面" style={{'--index':routes.findIndex(([p])=>p===pathname)} as React.CSSProperties}>{routes.map(([p,name])=><Link key={p} href={p+suffix} aria-current={pathname===p?'page':undefined}>{name}</Link>)}</nav>
    <div className="who"><button onClick={toggle} aria-label={'切换主题，当前'+themeName}>{themeName}主题</button><InlineLogout/></div></header>;
}
