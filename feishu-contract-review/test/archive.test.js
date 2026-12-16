import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReviewQueue } from '../src/util/reviewQueue.js';

test('local and remote receipts, degraded restart, recover once without resending', async t=>{
  const cwd=process.cwd();
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'contract-archive-'));
  process.chdir(temp);
  t.after(()=>{process.chdir(cwd);fs.rmSync(temp,{recursive:true,force:true});});
  Object.assign(process.env,{FEISHU_APP_ID:'test',FEISHU_APP_SECRET:'test',LLM_API_KEY:'test',BITABLE_TABLE_ID:'', BITABLE_APP_TOKEN:''});
  const {config}=await import('../src/config.js');
  const {getClient}=await import('../src/feishu/client.js');
  const {saveSummaryRecord,repairArchive}=await import('../src/store/index.js');
  const target=getClient().bitable.v1.appTableRecord;
  const remote=new Map(),tokens=new Map(),sent=[];
  const fields={createdAt:new Date().toISOString(),title:'本地模拟',items:['不应重复存储'],status:'summarized',sourceType:'docx',chatId:''};
  let offline=true;
  const calls=t.mock.method(target,'create',async({data,params})=>{
    const id=data.fields.来源消息ID;
    if (!tokens.has(id)) tokens.set(id,params.client_token);
    assert.equal(params.client_token,tokens.get(id));
    assert.match(params.client_token,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    if (id==='down'&&offline) throw Error('offline');
    assert.equal(remote.has(id),false);
    remote.set(id,{record_id:'rec_'+id,fields:{来源消息ID:[{text:id}]}});
    if (id==='timeout') throw Error('timeout after commit');
    return {code:0,data:{record:remote.get(id)}};
  });
  const searches=t.mock.method(target,'search',async({data})=>{
    const id=data.filter.conditions[0].value[0];
    return {code:0,data:{items:remote.has(id)?[remote.get(id)]:[],has_more:false}};
  });
  const handler=async(event,job)=>{
    const id=event.message.message_id;
    await job.send('card',{id},async()=>{sent.push(id);return 'delivery-'+id;});
    const archive=await job.once('record',()=>saveSummaryRecord({...fields,messageId:id}));
    return {outcome:'delivered',archive};
  };
  const directory='data/review-jobs';
  const original=new ReviewQueue({directory,handler});
  const processOne=async id=>{
    original.enqueue({message:{message_id:id}});
    for(let n=0;n<200 && original.active.size;n++)await new Promise(r=>setTimeout(r,5));
    assert.equal(original.jobs.get(id).status,'done');
    return original.jobs.get(id).archive;
  };
  assert.deepEqual(await processOne('local'),{backend:'jsonl'});
  config.bitable={appToken:'app',tableId:'one'};
  assert.equal((await processOne('ok')).recordId,'rec_ok');
  for(const id of ['down','timeout'])assert.equal((await processOne(id)).degraded,true);
  const receipts=fs.readFileSync('data/records.jsonl','utf8').trim().split('\n').map(s=>JSON.parse(s));
  assert.equal(receipts.length,4);
  assert.equal(receipts[1].archive.recordId,'rec_ok');
  assert.equal(receipts[1].items,undefined);
  assert.equal(receipts[1].title,undefined);
  original.stop();
  offline=false;
  const queue=new ReviewQueue({directory,handler});
  const run=(id,preview=false)=>repairArchive(id,{queue,preview});
  assert.match((await run('down',true)).text,/不重发/);
  config.bitable.tableId='changed';
  await assert.rejects(run('down'));
  config.bitable.tableId='one';
  assert.equal(searches.mock.callCount(),0);
  await assert.rejects(run('local'));
  const time=queue.jobs.get('down').updatedAt;
  assert.match((await run('down')).text,/已补写/);
  assert.equal(queue.jobs.get('down').updatedAt,time);
  assert.match((await run('timeout')).text,/已匹配/);
  for(const id of ['down','timeout'])assert.match((await run(id)).text,/无需补写/);
  assert.equal(searches.mock.callCount(),2);
  assert.equal(calls.mock.callCount(),4);
  assert.deepEqual(sent,['local','ok','down','timeout']);
  assert.equal(remote.size,3);
  assert.equal(fs.readFileSync('data/records.jsonl','utf8').trim().split('\n').length,4);
  const restored=new ReviewQueue({directory,handler});
  assert.equal(restored.jobs.get('down').archive.recordId,'rec_down');
  assert.equal(restored.jobs.get('timeout').archive.recordId,'rec_timeout');
});

test('incomplete or conflicting source lookup cannot authorize another write',async t=>{
  const {findSummaryRecord}=await import('../src/feishu/bitable.js');
  const {getClient}=await import('../src/feishu/client.js');
  const search=t.mock.method(getClient().bitable.v1.appTableRecord,'search');
  for (const data of [{}, {items:[{},{}]}, {items:[],has_more:true}, {items:[{record_id:'wrong',fields:{来源消息ID:'other'}}]}]) {
    search.mock.mockImplementation(async()=>({code:0,data}));
    await assert.rejects(findSummaryRecord('id'));
  }
});
