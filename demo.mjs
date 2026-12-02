import {mkdtempSync, mkdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {randomBytes, pbkdf2Sync} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {beijingDay, shiftDay} from './web-app/shared/usage-history-client.ts';

const root = mkdtempSync(join(tmpdir(), 'agent-ops-demo-'));
const web = join(import.meta.dirname, 'web-app');
const email = 'demo@example.invalid';
const password = randomBytes(18).toString('base64url');
const salt = randomBytes(16);
function write(key, value) {
  const file = join(root, key);
  mkdirSync(dirname(file), {recursive:true, mode:0o700});
  writeFileSync(file, JSON.stringify(value), {mode:0o600});
}
write('auth/admin.json', {
  email,
  passwordSalt:salt.toString('base64url'),
  passwordHash:pbkdf2Sync(password, salt, 100000, 32, 'sha256').toString('base64url'),
  credentialVersion:randomBytes(16).toString('hex'),
});
const now = Date.now(), today = beijingDay(now);
const agents=[
 ['consumer','healthy',true,'connected',0,0],
 ['project','attention',true,'connected',2,1],
 ['contract','healthy',true,'connected',0,0],
 ['meeting','limited',true,'unknown',0,0],
].map(([id,health,running,connection,attention,pending])=>({
 id,health,running,connection,attention,pending,lastSuccessAt:now-90*60000,lastSuccessDate:id==='consumer'?today:null,
 taskScope:id==='consumer'?'daily':id==='contract'?'queue':'summary',dataReadable:true,usage:null,
}));
const bucket=Math.floor(now/1800000);
const history=Array.from({length:48},(_,i)=>({
 at:(bucket-47+i)*1800000+1000,states:agents.map(a=>({id:a.id,health:a.id==='project'&&i>38?'attention':a.id==='meeting'&&i>42?'limited':'healthy'})),
})).filter((_,i)=>i!==8&&i!==17&&i!==18);
write('monitor/v1/state.json',{
 receivedAt:now,history,packet:{observedAt:now,agents,resources:{
  sampledAt:now,cpu:{cores:2,usedPercent:4.8,sampleSeconds:1},
  memory:{usedBytes:1073741824,totalBytes:3837677568,availableBytes:2763935744},
  disk:{usedBytes:8386764990,totalBytes:52721041408,availableBytes:41182972182},
 }},
});
const calls=[21,34,12,0,38,55,26];
for(const [a,agent] of agents.entries()){
 const records=new Map();
 for(const [i,callCount] of calls.entries()){
  const date=shiftDay(today,i-6),month=date.slice(0,7);
  const days=records.get(month)??[];
  if(callCount)days.push({date,usage:{calls:callCount+a,failures:0,unpriced:i===5?1:0,lowerCny:callCount/90,upperCny:callCount/70,details:{from:date,to:date,pricingSnapshot:today,inputTokens:callCount*840,outputTokens:callCount*240,cacheHitTokens:0,modelCalls:callCount+a,searchCalls:0,fetchCalls:0,otherCalls:0}}});
  records.set(month,days);
 }
 for(const [month,days] of records)write('usage/v1/'+agent.id+'/'+month+'.json',{version:1,agent:agent.id,month,observedAt:now,meteredSince:now-6*86400000,through:today,days});
}

console.log('本地演示地址 http://127.0.0.1:3218');
console.log('邮箱 ' + email);
console.log('临时密码 ' + password);
console.log('本次模拟数据目录 ' + root);
const run = spawnSync(process.execPath, [
  join(web, 'node_modules/next/dist/bin/next'), 'dev', '--webpack',
  '--hostname', '127.0.0.1', '--port', '3218',
], {
  cwd:web, stdio:'inherit',
  env:{...process.env, NODE_ENV:'development', NEXT_TELEMETRY_DISABLED:'1',
    MONITOR_STORAGE:'filesystem', MONITOR_DATA_DIR:root, MONITOR_ORIGIN:'http://127.0.0.1:3218'},
});
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
