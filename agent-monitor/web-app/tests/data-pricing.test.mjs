import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pricingCoverage,validUsage,usageAmount} from '../shared/usage.ts';
import {usageSummary} from '../../collector/collector.mjs';
import {buildArchives} from '../../collector/usage-archive.mjs';
import {summarizeArchive,parseUsageMonth} from '../shared/usage-history.ts';

const meters=[
 ['日报','feishu-consumer-daily/src/usage.js'],['合同','feishu-contract-review/src/monitor/telemetry.mjs'],
 ['会议','feishu-meeting-minutes/src/monitor/telemetry.mjs'],['项目','feishu-project-management/src/monitor/telemetry.mjs']
];
const at=Date.parse('2026-11-19T15:59:59.999Z');
const sample={kind:'chat',model:'deepseek-flash',usage:{prompt_tokens:1000,completion_tokens:100,prompt_cache_hit_tokens:0},at,ok:true};
for(const [agent,file] of meters)test(agent+' preserves historical snapshot and refuses guesses about provider/model/date',async t=>{
 const {estimateUsage,UsageMeter}=await import('../../../'+file);
 assert.equal(estimateUsage(sample).lower,0.0014);
 assert.equal(estimateUsage({...sample,at:at+1}).code,'expired');
 assert.equal(estimateUsage({...sample,at:Date.parse('2026-10-19T15:59:59Z')}).code,'expired');
 assert.equal(estimateUsage({...sample,model:'deepseek-v4-flash'}).code,'model');
 assert.equal(estimateUsage({...sample,provider:'other'}).code,'provider');
 assert.equal(estimateUsage({...sample,model:'unpriced:deepseek-flash'}).code,'provider');
 assert.equal(estimateUsage({...sample,model:'constructor'}).code,'model');
 assert.equal(estimateUsage({...sample,usage:null}).code,'missing');
 assert.equal(estimateUsage({...sample,ok:false}).code,'failed');
 const root=fs.mkdtempSync(join(tmpdir(),'pricing-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const dir=join(root,'消费日报代码库/runtime/usage'),meter=new UsageMeter(dir);
 for(const event of [sample,{...sample,at:at+1},{...sample,model:'deepseek-v4-flash'},{...sample,provider:'other'},{...sample,ok:false},{...sample,usage:null}])meter.record(event);
 const first=usageSummary(meter.summary('2026-11-19','2026-11-20'));
 assert.ok(validUsage(first));assert.deepEqual(first.unpricedReasons,{failed:1,provider:1,model:1,expired:1,missing:1,other:0});
 const [month]=buildArchives(root,at+1).archives;
 const archived=summarizeArchive([parseUsageMonth({...month,observedAt:at+1},at+1)],null,'2026-11-20').usage;
 assert.equal(archived.lowerCny,0.0014);assert.deepEqual(archived.unpricedReasons,first.unpricedReasons);
 assert.match(pricingCoverage(archived),/快照不在有效期/);
 assert.equal(validUsage({...first,unpricedReasons:{...first.unpricedReasons,other:1}}),false);
 assert.equal(validUsage({...first,unpricedReasons:{...first.unpricedReasons,secret:0}}),false);
});
test('historical zero and absent pricing cannot be confused',()=>{
 const zero={calls:1,unpriced:0,failures:0,lowerCny:0,upperCny:0};
 assert.equal(usageAmount(zero),'¥0.00');assert.equal(pricingCoverage(zero),'');
 const unavailable={...zero,unpriced:1};assert.equal(usageAmount(unavailable),'—');
 assert.match(pricingCoverage(unavailable),/未记录原因/);
});
