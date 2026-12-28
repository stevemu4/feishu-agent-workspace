import {createHash} from "node:crypto";
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DailyEditions } from '../src/daily-editions.js';
import { EvidenceReports,dailyRequest } from '../src/evidence-reports.js';
import { atomicJson } from '../src/job-ledger.js';
import { emptyPreferences,preferenceFingerprint } from '../src/preferences.js';

const request=dailyRequest('2026-11-04');
const now=Date.parse('2026-11-05T10:00:00Z');
const fixture=(name='星巴克')=>({version:'v21',createdAt:now-1000,startDate:request.startDate,endDate:request.endDate,isRange:false,items:[{sourceId:'E1',brand:name,category:'tea',source:{url:'https://example.com/news/1'}}],report:`消费日报｜2026-11-04\n🥤 茶饮行业上新动态\n①【${name}】新品上新：${name}推出秋季限定咖啡产品，目前已在全国门店上架。｜[来源](https://example.com/news/1)`});
const temporary=fn=>async()=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'daily-editions-'));try{await fn(dir);}finally{fs.rmSync(dir,{recursive:true,force:true});}};

test('a frozen issue survives model/version changes, expiry and manual versus scheduled entry',temporary(async dir=>{
  const store=new DailyEditions({dir,now:()=>now});const frozen=store.publish(request,fixture());
  const fail=()=>{throw Error('Must not search, collect or edit again');};
  const service=new EvidenceReports({dir,profile:'different-model-and-version',now:()=>now+30*86400000,discover:fail,collect:fail,edit:fail,log:()=>{}});
  assert.deepEqual(await service.get(request),frozen);
  assert.deepEqual(await service.get({...request,history:{fingerprint:'scheduled-history',items:[{fact:'old'}]}}),frozen);
  assert.equal(service.flightKey(request),service.flightKey({...request,history:{fingerprint:'other'}}));
}));

test('legacy migration preserves the earliest issue instead of silently taking a new selection',temporary(dir=>{
  const token=preferenceFingerprint(emptyPreferences());
  atomicJson(path.join(dir,`daily-${request.startDate}-${request.endDate}.v20.old.${token}.manual.json`),fixture());
  atomicJson(path.join(dir,`daily-${request.startDate}-${request.endDate}.v22.new.${token}.manual.json`),{...fixture('瑞幸'),createdAt:now});
  const store=new DailyEditions({dir,now:()=>now});const saved=store.importLegacy(request);
  assert.match(saved.report,/星巴克/);assert.doesNotMatch(saved.report,/瑞幸/);
}));

test('explicit refresh archives the old issue, labels the new edition, and does not rewrite old reports',temporary(dir=>{
  const store=new DailyEditions({dir,now:()=>now});const original=store.publish(request,fixture());
  assert.equal(store.publish(request,fixture('瑞幸')).report,original.report);
  const updated=store.publish(request,fixture('瑞幸'),{replace:true});
  assert.match(updated.report,/第2版/);assert.match(updated.report,/瑞幸/);
  const file=fs.readdirSync(path.join(dir,'editions/archive'))[0];
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'editions/archive',file))).packet.report,original.report);
}));

test('wording edits cannot silently add, remove, reorder or swap source articles',temporary(dir=>{
  const store=new DailyEditions({dir,now:()=>now});const original=fixture();store.publish(request,original);
  const edited={...original,report:original.report.replace('秋季限定','季节限定')};
  assert.match(store.publish(request,edited,{replace:true,kind:'edit'}).report,/季节限定/);
  for(const items of [[],[{...original.items[0],sourceId:'E2'}],[{...original.items[0],source:{url:'https://example.com/news/2'}}]]) {
    assert.throws(()=>store.publish(request,{...edited,items},{replace:true,kind:'edit'}),/不得增删替换/);
  }
}));

test('preference editions stay isolated, and corrupt canonical data never triggers a fresh search',temporary(async dir=>{
  const store=new DailyEditions({dir,now:()=>now});store.publish(request,fixture());
  const other={...request,preferences:{...emptyPreferences(),brands:['瑞幸']}};
  assert.equal(store.read(other),null);assert.equal(store.importLegacy(other),null);
  fs.writeFileSync(store.file(request),'{broken');
  const service=new EvidenceReports({dir,profile:'x',now:()=>now,log:()=>{},discover:()=>{throw Error('search forbidden');}});
  await assert.rejects(()=>service.get(request),/停止重新生成/);
}));

test('a failed explicit refresh leaves the previous edition available',temporary(async dir=>{
  const store=new DailyEditions({dir,now:()=>now});const saved=store.publish(request,fixture());
  const service=new EvidenceReports({dir,profile:'x',now:()=>now,log:()=>{},discover:async()=>{throw Error('offline');}});
  await assert.rejects(()=>service.get({...request,refresh:true}),/offline/);
  assert.deepEqual(await service.get(request),saved);
}));

test('supplements add discovered news while retaining all existing topics and their order',temporary(dir=>{
  const store=new DailyEditions({dir,now:()=>now});const original=fixture();store.publish(request,original);
  const extra={sourceId:'E2',brand:'瑞幸',category:'tea',source:{url:'https://example.com/news/2'}};
  const supplemented={...original,items:[...original.items,extra],report:original.report+'\n②【瑞幸】品牌联名：瑞幸推出联名主题杯，消费者购买指定饮品可获得。｜[来源](https://example.com/news/2)'};
  const saved=store.publish(request,supplemented,{replace:true,kind:'supplement'});
  assert.equal(saved.items.length,2);assert.equal(saved.editionKind,'supplement');assert.match(saved.report,/第2版/);
  assert.throws(()=>store.publish(request,{...supplemented,items:[extra]},{replace:true,kind:'supplement'}),/不能用新条目替换/);
  assert.throws(()=>store.publish(request,{...supplemented,items:[extra,...original.items]},{replace:true,kind:'supplement'}),/不能用新条目替换/);
}));

test('old topic-only edition is blocked until an explicit validated refresh archives it',temporary(dir=>{
  const store=new DailyEditions({dir,now:()=>now});
  const old=fixture();
  old.report=old.report.replace(/新品上新：.*?｜/,'新品上新：#星巴克# #咖啡新品#。｜');
  const record={schema:1,key:store.key(request),revision:1,packet:old,digest:createHash('sha256').update(JSON.stringify(old)).digest('hex')};
  atomicJson(store.file(request),record);
  assert.throws(()=>store.read(request),/话题/);
  assert.throws(()=>store.publish(request,old,{replace:true}),/话题/);
  assert.throws(()=>store.publish(request,fixture()),/话题/);
  assert.equal(store.publish(request,fixture(),{replace:true}).editionRevision,2);
  assert.equal(fs.readdirSync(path.join(dir,'editions/archive')).length,1);
}));
