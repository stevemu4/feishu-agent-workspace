import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { publishableUrl } from '../src/public-url.js';
import { prepareReportForDelivery, sanitizeReportUrls } from '../src/safe-log.js';
import { JobLedger, processJob } from '../src/job-ledger.js';
test('strips actual leaked query names, repeated and mixed-case keys, preserving article identifiers',()=>{
 const url=publishableUrl('https://example.com/a?id=7&xsec_token=FAKE&XSEC_TOKEN=FAKE2&api_key=FAKE3&access-key=FAKE4&utm_source=test#top');
 assert.equal(url,'https://example.com/a?id=7');
 assert.equal(sanitizeReportUrls('[来源](https://example.com/a?id=7&xsec_token=FAKE)\n来源：https://example.com/b?api_key=FAKE。'),'[来源](https://example.com/a?id=7)\n来源：https://example.com/b。');
});
test('secret report is blocked before task ledger persistence or sending',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'report-guard-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const previous=process.env.REVIEW_TEST_API_KEY;process.env.REVIEW_TEST_API_KEY='synthetic-secret-123456';
 t.after(()=>{if(previous===undefined)delete process.env.REVIEW_TEST_API_KEY;else process.env.REVIEW_TEST_API_KEY=previous;});
 const file=path.join(dir,'ledger.json'),ledger=new JobLedger(file);ledger.ensure('fake',{kind:'daily'});let sent=0;
 assert.throws(()=>prepareReportForDelivery('text '+process.env.REVIEW_TEST_API_KEY),/已阻止发送/);
 await processJob(ledger,'fake',{generate:async()=>process.env.REVIEW_TEST_API_KEY,send:async()=>{sent++;}});
 assert.equal(sent,0);assert(!fs.readFileSync(file,'utf8').includes(process.env.REVIEW_TEST_API_KEY));assert.equal(ledger.get('fake').error.stage,'safety');
});
