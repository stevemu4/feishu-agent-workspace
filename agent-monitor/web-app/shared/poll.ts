// The deadline covers the body as well as the headers. Superseded responses
// never reach the caller, even if an intermediary ignores AbortSignal.
export async function fetchJSON<T>(url:string,owner:AbortSignal,login:()=>void,timeout=12_000):Promise<T>{
 const controller=new AbortController();
 const cancel=()=>controller.abort();
 owner.addEventListener('abort',cancel,{once:true});
 const timer=setTimeout(cancel,timeout);
 try{
  owner.throwIfAborted();
  const response=await fetch(url,{cache:'no-store',signal:controller.signal,redirect:'error'});
  controller.signal.throwIfAborted();
  if(response.status===401) login();
  if(!response.ok)throw Error('request_failed');
  const data:T=await response.json();
  controller.signal.throwIfAborted();
  return data;
 }finally{clearTimeout(timer);owner.removeEventListener('abort',cancel);}
}
