// Run explicitly after npm run build. A fresh standalone copy, mock users,
// local files and a loopback-only process. No production config is inherited.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes,pbkdf2Sync} from 'node:crypto';
import {cpSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {hash} from '../lib/auth-core.ts';
import {parsePacket} from '../shared/agent-monitor.ts';
import {deliveries} from '../shared/delivery.ts';

const port=process.argv.includes('--port')?Number(process.argv[process.argv.indexOf('--port')+1]):3219;
assert.ok(Number.isInteger(port)&&port>=1024&&port<65536);
const origin='http://127.0.0.1:'+port;
const temp=mkdtempSync(join(tmpdir(),'delivery-smoke-'));
const site=join(temp,'app'),data=join(temp,'data');
const web=dirname(import.meta.dirname);
const save=(key,obj)=>{
 const file=join(data,key);
 mkdirSync(dirname(file),{recursive:true});
 writeFileSync(file,JSON.stringify(obj),{mode:0o600});
};
function fixture(role){
 const email=role+'@example.invalid',password=randomBytes(24).toString('base64url'),salt=randomBytes(16);
 save(role==='admin'?'auth/admin.json':'auth/viewers/'+hash(email)+'.json',{
  email,passwordSalt:salt.toString('base64url'),
  passwordHash:pbkdf2Sync(password,salt,100000,32,'sha256').toString('base64url'),
  credentialVersion:randomBytes(16).toString('hex')
 });
 return {email,password};
}
const get=(url,options={})=>fetch(origin+url,{redirect:'manual',signal:AbortSignal.timeout(8000),...options});
let child;
try{
 cpSync(join(web,'.next/standalone'),site,{recursive:true});
 cpSync(join(web,'.next/static'),join(site,'.next/static'),{recursive:true});
 cpSync(join(web,'public'),join(site,'public'),{recursive:true});
 const now=Date.now();
 const agents=['consumer','contract','meeting','project'].map(id=>({
  id,health:'healthy',running:true,connection:'connected',attention:0,pending:0,lastSuccessAt:id==='consumer'?now:null,lastSuccessDate:null,
  taskScope:id==='consumer'?'daily':id==='contract'?'queue':'summary',dataReadable:true,usage:null,
 }));
 const stateFile='monitor/v1/state.json';
 save(stateFile,{packet:parsePacket({observedAt:now,agents}),history:[],receivedAt:now});
 const admin=fixture('admin'),viewer=fixture('viewer');
 child=spawn(process.execPath,['server.js'],{cwd:site,env:{
  PATH:process.env.PATH,HOME:temp,HOSTNAME:'127.0.0.1',PORT:String(port),NEXT_TELEMETRY_DISABLED:'1',
  MONITOR_ORIGIN:origin,MONITOR_STORAGE:'filesystem',MONITOR_DATA_DIR:data,NODE_ENV:'production'
 },stdio:['ignore','pipe','inherit']});
 let ready=false;
 child.stdout.on('data',chunk=>{if(chunk.toString().includes('Ready in'))ready=true});
 for(let i=0;i<150&&!ready&&child.exitCode===null;i++)await delay(100);
 assert.ok(ready&&child.exitCode===null,'standalone did not start or port busy');
 assert.equal((await get('/api/status')).status,401);
 const next='/agents?range=30d&filter=attention';
 const start=await get(next);
 assert.equal(start.status,307);
 assert.equal(new URL(start.headers.get('location'),origin).searchParams.get('next'),next);
 for(const account of [admin,viewer]){
  const login=await get('/api/login',{method:'POST',headers:{origin},body:new URLSearchParams({...account,next})});
  assert.equal(login.status,303);
  assert.equal(login.headers.get('location'),origin+next);
  const headers={cookie:login.headers.getSetCookie().map(s=>s.split(';')[0]).join('; ')};
  const read=path=>get(path,{headers});
  for(const path of ['/','/agents','/operations','/access']){
   const res=await read(path);assert.equal(res.status,200,path);
   const html=await res.text();assert.match(html,/交付中心/);
   if(path==='/access')assert.equal(html.includes('此内容仅超级管理员可以访问'),account===viewer);
  }
  const status=await read('/api/status');
  assert.equal(status.status,200);
  assert.match(status.headers.get('cache-control'),/no-store/);
  const rows=deliveries(parsePacket((await status.json()).packet).agents);
  assert.equal(rows.length,1);assert.equal(rows[0].reason,'最近一次发送');
  const usage=await read('/api/usage?range=7d');
  assert.equal(usage.status,200);assert.equal(Object.keys((await usage.json()).agents).length,4);
  const path=join(data,stateFile),original=readFileSync(path);
  try{
   writeFileSync(path,'{');
   assert.equal((await read('/api/status')).status,503);
  }finally{writeFileSync(path,original)}
  assert.equal((await read('/api/status')).status,200);
  assert.equal((await get('/api/logout',{method:'POST',headers:{...headers,origin}})).status,303);
  assert.equal((await read('/api/status')).status,401);
 }
 console.log('PASS isolated production build: admin, viewer, routes, activity, usage, 503 recovery and revoked sessions');
}finally{
 if(child&&child.exitCode===null&&child.signalCode===null){
  const closed=once(child,'close');child.kill('SIGTERM');await closed;
 }
 rmSync(temp,{recursive:true,force:true});
}
