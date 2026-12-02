import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile);

// The entire snapshot shares one in-flight request and a 60-second cache.
// Failed refreshes never return old data as current.
export function webProjectReader({execute=exec,now=Date.now}={}){
 let cached,pending,expires=0;
 return async()=>{
  if(cached&&now()<expires)return cached;
  if(pending)return pending;
  pending=(async()=>{
   const {stdout}=await execute('/usr/bin/sudo',['-n','/usr/bin/python3','-I','/opt/agent-console/server/web_projects.py'],{timeout:28000,maxBuffer:256*1024,env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8'}});
   const result=JSON.parse(stdout);
   if(result.version!==1||!Array.isArray(result.projects)||result.projects.length!==2||result.projects.map(x=>x.id).join(',')!=='auspex,workshop')throw Error('invalid_web_snapshot');
   cached=result;expires=now()+60000;return result;
  })();
  try{return await pending;}finally{pending=null;}
 };
}
