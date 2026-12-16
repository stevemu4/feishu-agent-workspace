import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {syncBuiltinESMExports} from 'node:module';
import child from 'node:child_process';
import {parsePacket} from '../web-app/shared/agent-monitor.ts';
import {deliveries} from '../web-app/shared/delivery.ts';

test('installed layout resolves all four ledgers, costs and native activity without uploads',async t=>{
 const root=mkdtempSync(join(tmpdir(),'layout-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const original={...process.env};
 t.after(()=>{for(const key of ['AGENT_ROOT','AGENT_LAYOUT']){
   if(original[key]===undefined)delete process.env[key];else process.env[key]=original[key];
 }});
 process.env.AGENT_ROOT=root;
 process.env.AGENT_LAYOUT='installed';
 // No live service or loopback connection during this test.
 const status=t.mock.method(child,'execFileSync',()=>{throw Error('offline')});
 syncBuiltinESMExports();
 t.after(()=>{status.mock.restore();syncBuiltinESMExports()});
 const requests=t.mock.method(globalThis,'fetch',async()=>{throw Error('offline')});
 const {checkLayout,collect}=await import('./collector.mjs');
 const {agentFolders,buildArchives,day}=await import('./usage-archive.mjs');
 assert.throws(()=>checkLayout(),/missing_ledger_directory/);
 assert.throws(()=>agentFolders('auto'),/invalid_agent_layout/);
 assert.equal(agentFolders('legacy').contract,'合同审阅代码库');
 assert.equal(agentFolders('workspace').consumer,'feishu-consumer-daily');
 const put=(rel,item)=>{
  const file=join(root,rel);mkdirSync(dirname(file),{recursive:true});
  writeFileSync(file,JSON.stringify(item)+'\n');
 };
 const now=Date.now();
 put('consumer-daily/runtime/report-jobs.json',{jobs:{'sensitive-id':{kind:'daily',status:'sent',deliveredAt:now}}});
 put('project-management/data/feishu-store.json',{projects:{}});
 put('project-management/data/daily-summary-retries.json',{entries:[]});
 mkdirSync(join(root,'contract-review/data/review-jobs'),{recursive:true});
 put('meeting-minutes/data/health.json',{checkedAt:now,deliveryMode:'private'});
 put('meeting-minutes/data/state.json',{version:1,jobs:{}});
 for(const [agentId,base] of Object.entries(agentFolders())){
  const folder=base+(agentId==='consumer'?'/runtime':'/data');
  put(folder+(agentId==='consumer'?'/usage/':'/api-usage/')+day(now)+'.jsonl',{ok:true,at:now,kind:'chat'});
 }
 {
  checkLayout();
  const packet=parsePacket(await collect());
  assert.equal(packet.agents.filter(a=>a.dataReadable).length,4);
  const receipts=deliveries(packet.agents).filter(x=>x.queue==='archive');
  assert.equal(receipts.length,1);
  assert.ok(receipts.every(x=>x.owner==='consumer'));
  assert.doesNotMatch(JSON.stringify(packet),/sensitive-id/);
 }
 assert.equal(requests.mock.calls.length,2);
 assert.ok(requests.mock.calls.every(c=>c.arguments[0].startsWith('http://127.0.0.1:8766/')));
 const {archives,errors}=buildArchives(root,now);
 assert.deepEqual(errors,[]);
 assert.equal(archives.length,4);
 assert.ok(archives.every(a=>a.days[0].usage.calls===1));
});
