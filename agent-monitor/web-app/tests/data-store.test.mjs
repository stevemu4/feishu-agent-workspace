import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {inSequence} from '../lib/sequence.ts';
import {read,update} from '../lib/store.ts';
import {mergeUsageMonth} from '../shared/usage-history.ts';
import {updateState} from '../shared/agent-monitor.ts';

test('single-writer store keeps the latest heartbeat and every accepted day on concurrent upload or retry',async t=>{
 const root=await mkdtemp(join(tmpdir(),'monitor-store-'));
 const before={MONITOR_STORAGE:process.env.MONITOR_STORAGE,MONITOR_DATA_DIR:process.env.MONITOR_DATA_DIR};
 t.after(async()=>{
  for(const [k,v] of Object.entries(before))if(v===undefined)delete process.env[k];else process.env[k]=v;
  await rm(root,{recursive:true,force:true});
 });
 process.env.MONITOR_STORAGE='filesystem';process.env.MONITOR_DATA_DIR=root;
 const key='usage/v1/consumer/2026-12.json';
 const day=(date,calls)=>({date:'2026-12-'+date,usage:{calls}});
 const apply=(observedAt,...days)=>update(key,old=>mergeUsageMonth(old,{agent:'consumer',month:'2026-12',observedAt,days,meteredSince:1,through:'2026-12-17'}));
 await apply(1,day(15,1),day(16,1));
 await Promise.all([apply(3,day(16,3)),apply(2,day(16,2)),apply(3,day(16,3))]);
 assert.deepEqual((await read(key)).days,[day(15,1),day(16,3)]);
 const [bad,ok]=await Promise.allSettled([apply(4,day(16,1)),apply(5,day(17,1))]);
 assert.match(bad.reason.message,/ledger_regression/);assert.equal(ok.value.days.length,3);
 const heartbeat=observedAt=>update('monitor/v1/state.json',old=>updateState(old,{observedAt,agents:[]},10000));
 await Promise.all([heartbeat(9000),heartbeat(3000),heartbeat(6000)]);
 assert.equal((await read('monitor/v1/state.json')).receivedAt,9000);
});
test('independent keys make progress even while a write fails',async()=>{
 const order=[];
 await Promise.all([
  assert.rejects(inSequence('first',async()=>{order.push(1);await inSequence('second',async()=>order.push(2));throw Error('disk_full')}),/disk_full/),
  inSequence('first',async()=>order.push(3))
 ]);
 assert.deepEqual(order,[1,2,3]);
});
