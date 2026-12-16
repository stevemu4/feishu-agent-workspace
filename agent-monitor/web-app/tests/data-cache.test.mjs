import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildArchives} from '../../collector/usage-archive.mjs';
import {readArchiveRange,mergeCoverage} from '../lib/archive-reader.ts';
import {summarizeArchive,archiveKey} from '../shared/usage-history.ts';

test('sealed days are not reparsed, late writes invalidate only their day and partial tails fail closed',t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'sealed-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const file=join(root,'cache.json'),dir=join(root,'meeting-minutes/data/api-usage');
 fs.mkdirSync(dir,{recursive:true});
 const ledger=d=>join(dir,d+'.jsonl');
 const line=d=>JSON.stringify({at:Date.parse(d+'T04:00:00Z'),ok:true,kind:'chat',model:'private-model',estimate:{lower:.01,upper:.02}})+'\n';
 for(const d of ['2026-12-30','2026-12-31','2027-01-01'])fs.writeFileSync(ledger(d),line(d));
 const now=Date.parse('2027-01-01T10:00:00Z'),read=fs.readFileSync,seen=[];
 t.mock.method(fs,'readFileSync',(p,...args)=>{if(String(p).endsWith('.jsonl'))seen.push(p);return read(p,...args)});
 const run=()=>{seen.length=0;return buildArchives(root,now,file)};
 const first=run();assert.equal(seen.length,3);assert.equal(first.archives.length,2);
 assert.doesNotMatch(read(file,'utf8'),/private-model/);assert.equal(fs.statSync(file).mode&0o777,0o600);
 assert.deepEqual(run(),first);assert.deepEqual(seen,[ledger('2027-01-01')]);
 fs.appendFileSync(ledger('2026-12-30'),line('2026-12-30'));
 const revised=run();assert.deepEqual(seen,[ledger('2026-12-30'),ledger('2027-01-01')]);
 assert.deepEqual(revised,buildArchives(root,now));assert.equal(revised.archives[0].days[0].usage.calls,2);
 fs.writeFileSync(ledger('2026-12-30'),line('2026-12-30'));
 assert.deepEqual(run(),first);
 fs.appendFileSync(ledger('2026-12-31'),'{');
 const partial=run();assert.ok(partial.errors.includes('meeting'));assert.equal(partial.archives.length,0);
 fs.writeFileSync(ledger('2026-12-31'),line('2026-12-31'));
 assert.deepEqual(run(),first);
});

test('indexed queries read only overlapping months and distinguish missing months from empty ones',async()=>{
 const months=['2025-11','2025-12','2026-12','2027-01'].map((month,i)=>({
  agent:'consumer',month,days:[],meteredSince:Date.parse('2025-11-02T03:00:00Z'),through:month+'-28',observedAt:100+i
 }));
 const keys=months.map(row=>archiveKey(row.agent,row.month));
 const metadata=months.reduce(mergeCoverage,null);
 assert.equal(mergeCoverage(metadata,months[0]),metadata);
 const run=async(from,to,count,index=metadata)=>{
  const seen=[];
  const data=await readArchiveRange(keys,{from,to},async k=>{seen.push(k);return months[keys.indexOf(k)]},async()=>index);
  assert.equal(seen.length,count);assert.equal(data.meeting,null);
  assert.deepEqual(data.consumer,summarizeArchive(months,from,to));
  return data.consumer;
 };
 await run('2026-12-29','2027-01-04',2);
 await run('2027-01-01','2027-01-07',1);
 assert.deepEqual((await run('2026-02-01','2026-02-07',0)).gaps,['2026-02']);
 await run('2026-02-01','2026-02-07',1,null);
 await run(null,'2027-01-28',4);
 await assert.rejects(readArchiveRange(keys,{from:null,to:'2027-01-28'},async()=>null,async()=>null),/incomplete/);
});

test('each runtime reuses unchanged ledger aggregates, invalidates late appends and retries torn lines',async t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'meter-cache-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const date='2026-10-25';
 const row={kind:'chat',model:'deepseek-flash',ok:true,at:Date.parse(date+'T03:00:00Z'),usage:{prompt_tokens:100,completion_tokens:10}};
 const files=['feishu-consumer-daily/src/usage.js',...['meeting-minutes','contract-review','project-management'].map(s=>'feishu-'+s+'/src/monitor/telemetry.mjs')];
 const read=fs.readFileSync;
 let count=0;
 t.mock.method(fs,'readFileSync',(p,...args)=>{if(String(p).endsWith('.jsonl'))count++;return read(p,...args)});
 for(const [index,module] of files.entries()){
  const {UsageMeter}=await import('../../../'+module);
  const dir=join(root,String(index)),meter=new UsageMeter(dir);
  meter.record(row);count=0;
  assert.equal(meter.summary(date,date).calls,1);
  assert.equal(meter.summary(date,date).calls,1);assert.equal(count,1);
  meter.record(row);assert.equal(meter.summary(date,date).calls,2);assert.equal(count,2);
  const file=join(dir,date+'.jsonl'),current=read(file,'utf8');
  fs.appendFileSync(file,'{');assert.throws(()=>meter.summary(date,date),/incomplete_ledger/);
  fs.writeFileSync(file,current);assert.equal(meter.summary(date,date).calls,2);
 }
});
