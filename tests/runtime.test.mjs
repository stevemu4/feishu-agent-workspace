import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {Jobs,startAdmin,redactor} from '../shared/runtime.mjs';
import {action,field,AGENTS} from '../shared/protocol.mjs';
import {onceDelivery,configuration} from '../shared/adapter-kit.mjs';
import {createGateway} from '../server/gateway.mjs';
const token='gateway-'.repeat(8),adminToken='admin-'.repeat(8);
function temp(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'console-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
async function settled(jobs,id){for(let n=0;n<100;n++){const j=jobs.get(id);if(['ok','warn'].includes(j.state))return j;await new Promise(r=>setTimeout(r,5));}throw Error('not settled');}
test('job IDs survive reconnect/restart, never persist input/result content, expire memory results',async t=>{
 const dir=temp(t),jobs=new Jobs(dir,{ttl:15});t.after(()=>jobs.close());let count=0;
 const id=randomUUID(),input={preview:true,text:'PRIVATE_INPUT'};
 const submit=args=>jobs.submit({requestId:id,action:'generate',args,execute:async()=>{count++;return {text:'PRIVATE_RESULT'};}});
 submit(input);submit(input);assert.throws(()=>submit({...input,text:'different'}),e=>e.status===409);
 assert.equal((await settled(jobs,id)).state,'ok');assert.equal(count,1);assert.equal(jobs.result(id).text,'PRIVATE_RESULT');
 const disk=fs.readFileSync(jobs.file,'utf8');assert.ok(!disk.includes('PRIVATE_'));const restarted=new Jobs(dir);t.after(()=>restarted.close());assert.equal(restarted.get(id).state,'ok');
 await new Promise(r=>setTimeout(r,35));assert.equal(jobs.results.size,0);assert.throws(()=>jobs.result(id),e=>e.status===410);
});
test('ambiguous outbound receipt blocks resending even after the caller restarts',async t=>{
 const file=path.join(temp(t),'delivery.json');let calls=0;const send=()=>{calls++;throw Error('network_lost');};
 await assert.rejects(onceDelivery(file,'r1',{x:1},send));await assert.rejects(onceDelivery(file,'r1',{x:1},send));assert.equal(calls,1);
});
test('redaction removes exact secrets, escaped multiline keys, bearer tokens and source URLs',()=>{
 const clean=redactor({API_KEY:'secret-value',PRIVATE_KEY:'line1\nline2'});
 const text=clean(JSON.stringify({key:'line1\nline2',s:'secret-value',auth:'Bearer abc123',url:'https://x.feishu.cn/docx/private'}));
 for(const s of ['secret-value','line1','line2','abc123','private'])assert.ok(!text.includes(s),s);
});
test('admin and gateway enforce auth, confirmation, schema, idempotency and isolated capabilities',async t=>{
 const dir=temp(t);let effects=0;const configurationAPI=configuration('consumer',{DAILY_REPORT_HOUR:8,DAILY_REPORT_MINUTE:0},path.join(dir,'config.json'));
 const adapter={...configurationAPI,status:async()=>({state:'ok',connection:'connected',headline:'test',detail:'',todayCompleted:0,pending:0}),automations:async()=>[],runs:async()=>[],actions:async()=>[action('generate','生成',{text:field('内容')})],execute:async(_name,args)=>{if(!args.preview)effects++;return {text:args.text};}};
 // port=0 is explicitly permitted in tests; production uses its configured nonzero port.
 const admin=startAdmin({id:'consumer',adapter,port:0,token:adminToken,directory:path.join(dir,'admin')});assert.ok(admin);await once(admin.server,'listening');
 t.after(()=>new Promise(r=>admin.server.close(r)));
 const calls=[];const gateway=createGateway({token,agents:[{...AGENTS[0],port:admin.server.address().port,token:adminToken}],directory:path.join(dir,'gateway'),port:0,system:async()=>({ActiveState:'active'}),execCommand:async(...args)=>{calls.push(args);return {stdout:'secret '+adminToken};}});await gateway.listen();t.after(()=>new Promise(r=>gateway.server.close(r)));
 const url='http://127.0.0.1:'+gateway.server.address().port;
 async function request(route,method='GET',value,headers={}){const r=await fetch(url+route,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json',...headers},body:value===undefined?undefined:JSON.stringify(value)});return {status:r.status,data:await r.json()};}
 assert.equal((await request('/overview','GET',undefined,{authorization:'Bearer wrong'})).status,401);
 assert.equal((await request('/overview','GET',undefined,{origin:'https://example.com'})).status,403);
 assert.equal((await request('/overview')).data.agents[0].reachable,true);
 const id=randomUUID(),route='/agents/consumer/admin/actions/generate',headers={'x-request-id':id};
 assert.equal((await request(route,'POST',{preview:false,text:'test'},headers)).status,409);
 assert.equal((await request(route,'POST',{preview:true,text:'test',unexpected:'x'},headers)).status,400);
 assert.equal((await request(route,'POST',{preview:false,confirm:true,text:'CONFIDENTIAL_BODY'},headers)).status,202);
 await settled(admin.jobs,id);
 assert.equal((await request(route,'POST',{preview:false,confirm:true,text:'CONFIDENTIAL_BODY'},headers)).status,202);assert.equal(effects,1);
 assert.equal((await request(route,'POST',{preview:false,confirm:true,text:'different'},headers)).status,409);
 assert.equal((await request('/agents/consumer/admin/redact','POST',{text:'x'},headers)).status,404);
 assert.equal((await request('/agents/consumer/restart','POST',{confirm:true},headers)).status,403);assert.equal(calls.length,0);
 const logs=await request('/agents/consumer/logs');assert.equal(logs.status,200);assert.ok(!logs.data.text.includes(adminToken));assert.deepEqual(calls[0].slice(0,2),['/usr/bin/sudo',['-n','/usr/local/libexec/agent-console-journal','feishu-consumer-daily.service','100','all','-']]);
 const audit=(await request('/audit')).data.items;assert.ok(audit.some(r=>r.requestId===id&&r.phase==='completed'));assert.ok(!JSON.stringify(audit).includes('CONFIDENTIAL_BODY'));
 const cfg='/agents/consumer/admin/config';assert.equal((await request(cfg,'PUT',{confirm:true,revision:0,values:{DAILY_REPORT_HOUR:9}},{'x-request-id':randomUUID()})).status,200);
 assert.equal((await request(cfg,'PUT',{confirm:true,revision:0,values:{DAILY_REPORT_HOUR:10}},{'x-request-id':randomUUID()})).status,409);
 assert.equal((await request(cfg,'PUT',{confirm:true,revision:1,values:{API_KEY:'leak'}},{'x-request-id':randomUUID()})).status,400);
});
test('gateway only executes approved restart units, with request deduplication',async t=>{
 const calls=[],dir=temp(t);const gateway=createGateway({token,agents:[{...AGENTS[0],token:adminToken}],directory:dir,port:0,canRestart:true,execCommand:async(...args)=>{calls.push(args);return {stdout:''};}});await gateway.listen();t.after(()=>new Promise(r=>gateway.server.close(r)));
 const base='http://127.0.0.1:'+gateway.server.address().port,id=randomUUID();const run=()=>fetch(base+'/agents/consumer/restart',{method:'POST',headers:{authorization:'Bearer '+token,'x-request-id':id},body:JSON.stringify({confirm:true})});
 assert.equal((await run()).status,202);await new Promise(r=>setTimeout(r,20));assert.equal((await run()).status,202);assert.equal(calls.length,1);assert.deepEqual(calls[0].slice(0,2),['/usr/bin/sudo',['-n','/usr/bin/systemctl','restart','feishu-consumer-daily.service']]);
 const receipt=await fetch(base+'/restart-jobs/'+id,{headers:{authorization:'Bearer '+token}});assert.equal((await receipt.json()).state,'ok');
});
