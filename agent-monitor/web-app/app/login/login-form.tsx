'use client';
import {useEffect,useRef,useState} from 'react';
export default function LoginForm({error,target}:{error:string|null;target:string}){
  const [show,setShow]=useState(false),[pending,setPending]=useState(false);
  const password=useRef<HTMLInputElement>(null),submitted=useRef(false);
  useEffect(()=>{
    if(error)password.current?.focus();
    function reset(){submitted.current=false;setPending(false);}
    window.addEventListener('pageshow',reset);
    return ()=>window.removeEventListener('pageshow',reset);
  },[error]);
  return <form action="/api/login" method="post" onSubmit={e=>{if(submitted.current){e.preventDefault();return;}submitted.current=true;setPending(true);}}>
    <input type="hidden" name="next" value={target}/>
    <label htmlFor="email">登录邮箱</label><input id="email" name="email" type="email" autoComplete="username" required maxLength={254}/>
    <label htmlFor="password">密码</label><div className={'passwordField'+(error?' invalid':'')}>
      <input ref={password} id="password" name="password" type={show?'text':'password'} autoComplete="current-password" aria-describedby={error?'login-error':undefined} required minLength={8} maxLength={128}/>
      <button type="button" aria-pressed={show} onClick={()=>setShow(!show)}>{show?'隐藏':'显示'}密码</button></div>
    {error&&<p id="login-error" role="alert" className="loginError">{error}</p>}
    <button type="submit" disabled={pending}>{pending?'正在验证…':'登录'}</button>
  </form>;
}
