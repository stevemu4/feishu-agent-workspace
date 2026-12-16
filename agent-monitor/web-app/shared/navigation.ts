import {selectionFor,selectionQuery} from './monitor-view.ts';
import {beijingDay} from './usage-history-client.ts';
export type Query=Record<string,string|string[]|undefined>;
export function agentFilter(value:string|null){return value==='attention'||value==='wait'||value==='healthy'?value:'all'}
export function monitorPath(input:unknown){
 if(typeof input!=='string'||input.length>512)return '/';
 const match=/^(\/|\/agents|\/access|\/operations)(?:\?([^#]*))?(?:#(project|meeting|contract|consumer))?$/.exec(input);
 if(!match)return '/';
 const [,path,q,hash]=match,params=new URLSearchParams(q);
 const kept=new URLSearchParams(selectionQuery(selectionFor(params,beijingDay())));
 const category=agentFilter(params.get('filter'));
 if(path==='/agents'&&category!=='all')kept.set('filter',category);
 return path+(kept.size?'?'+kept:'')+(path==='/agents'&&hash?'#'+hash:'');
}
export function loginPath(path:string,params:Query={}){
 const q=new URLSearchParams();
 for(const [k,v] of Object.entries(params))if(typeof v==='string'&&['range','from','to','filter'].includes(k))q.set(k,v);
 const target=monitorPath(path+(q.size?'?'+q:''));
 return target==='/'?'/login':'/login?next='+encodeURIComponent(target);
}
