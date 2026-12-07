import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parseUsageMonth,mergeUsageMonth,summarizeArchive,selectRange,historySigningMessage,validHistorySignature} from '../shared/usage-history.ts';
import {buildArchives,syncArchives} from '../../collector/usage-archive.mjs';
const now=Date.parse('2026-11-03T04:00:00Z');
const usage=date=>({calls:1,failures:0,unpriced:0,lowerCny:.005,upperCny:.005,details:{from:date,to:date,pricingSnapshot:'2026-10-20',inputTokens:10,outputTokens:5,cacheHitTokens:0,modelCalls:0,searchCalls:1,fetchCalls:0,otherCalls:0}});
const month=(date='2026-11-02')=>({version:1,agent:'consumer',month:date.slice(0,7),observedAt:now,meteredSince:Date.parse('2026-10-20T00:00:00Z'),through:'2026-11-03',days:[{date,usage:usage(date)}]});
test('default seven days crosses month and uses Beijing midnight; custom dates are strict',()=>{
 assert.deepEqual(selectRange(new URLSearchParams(),now),{range:'7d',from:'2026-10-28',to:'2026-11-03'});
 assert.equal(selectRange(new URLSearchParams(),Date.parse('2026-11-03T16:00:00Z')).to,'2026-11-04');
 assert.equal(selectRange(new URLSearchParams('range=all'),now).from,null);
 for(const q of ['range=custom&from=2026-02-30&to=2026-11-03','range=custom&from=2026-11-03&to=2026-11-02','range=custom&from=2026-11-03&to=2026-11-04','range=custom','range=no'])assert.throws(()=>selectRange(new URLSearchParams(q),now));
 assert.equal(selectRange(new URLSearchParams('range=custom&from=2026-11-03&to=2026-11-03'),now).from,'2026-11-03');
});
test('archive only accepts signed allowlisted aggregates; rejects private data and false dates',()=>{
 assert.equal(parseUsageMonth(month(),now).days.length,1);
 for(const change of [m=>m.secret='private',m=>m.days[0].text='private',m=>m.days[0].usage.details.url='private',m=>m.days.push(m.days[0]),m=>m.days[0].date='2026-10-20',m=>m.observedAt=now-120001,m=>m.month='../../auth',m=>m.days[0].usage.calls=-1,m=>m.through='2026-11-04']){const m=month();change(m);assert.throws(()=>parseUsageMonth(m,now));}
 const {privateKey,publicKey}=generateKeyPairSync('ed25519'),key=publicKey.export({type:'spki',format:'pem'}),body=JSON.stringify(month()),sig=sign(null,historySigningMessage(body),privateKey).toString('base64url');
 assert.ok(validHistorySignature(body,sig,key));assert.equal(validHistorySignature(body+' ',sig,key),false);assert.equal(validHistorySignature(body,sign(null,Buffer.from('auspex-agent-monitor:v1\n'+body),privateKey).toString('base64url'),key),false);
});
test('updates are idempotent; newer days add rather than erase; truncated ledgers cannot overwrite history',()=>{
 const first=month();assert.equal(mergeUsageMonth(first,first),first);
 const newer={...month('2026-11-03'),observedAt:now+1};assert.equal(mergeUsageMonth(first,newer).days.length,2);
 const truncated=month();truncated.observedAt++;truncated.days[0].usage.calls=0;assert.throws(()=>mergeUsageMonth(first,truncated),/regression/);
 assert.equal(mergeUsageMonth(first,{...newer,observedAt:now-1}),first);
});
test('history survives month boundaries and filters inclusively without re-pricing',()=>{
 const months=[month('2026-10-20'),month('2026-10-31'),month('2026-11-02')];
 assert.equal(summarizeArchive(months,null,'2026-11-03').usage.calls,3);
 assert.equal(summarizeArchive(months,'2026-10-28','2026-11-03').usage.calls,2);
 assert.equal(summarizeArchive(months,'2026-10-31','2026-10-31').usage.lowerCny,.005);
 assert.equal(summarizeArchive(months,'2026-10-01','2026-10-19').usage.calls,0);
 assert.equal(summarizeArchive([],null,'2026-11-03'),null);
 const unknown=month();unknown.days[0].usage.unpriced=1;unknown.days[0].usage.lowerCny=0;unknown.days[0].usage.upperCny=0;assert.equal(summarizeArchive([unknown],null,'2026-11-03').usage.unpriced,1);
});
test('collector reads every local date, preserves stored prices, retries corrupt ledger without publishing partial data',()=>{
 const root=mkdtempSync(path.join(tmpdir(),'archive-test-')),dir=path.join(root,'消费日报代码库/runtime/usage');mkdirSync(dir,{recursive:true});
 try{for(const date of ['2026-10-20','2026-11-02'])writeFileSync(path.join(dir,date+'.jsonl'),JSON.stringify({at:Date.parse(date+'T01:00:00Z'),kind:'search',ok:true,estimate:{lower:.007,upper:.008},pricingSnapshot:'2026-10-20'})+'\n');
 let out=buildArchives(root,now);assert.equal(out.archives.length,2);assert.equal(out.archives[0].days[0].usage.lowerCny,.007);for(const m of out.archives)assert.doesNotThrow(()=>parseUsageMonth({...m,observedAt:now},now));
 writeFileSync(path.join(dir,'2026-11-02.jsonl'),'{bad');out=buildArchives(root,now);assert.equal(out.archives.length,0);assert.ok(out.errors.includes('consumer'));
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('archive sync retries failed writes; successful unchanged batches are skipped, daily reconciliation remains',async()=>{
 const root=mkdtempSync(path.join(tmpdir(),'archive-sync-')),dir=path.join(root,'合同审阅代码库/data/api-usage');mkdirSync(dir,{recursive:true});writeFileSync(path.join(dir,'started.json'),JSON.stringify({at:now-1000}));const {privateKey}=generateKeyPairSync('ed25519');
 let calls=0;const options={root,key:privateKey,stateFile:path.join(root,'state.json'),url:'https://monitor.auspex-ai.cn/api/usage/archive',now,fetchImpl:async()=>{calls++;return{ok:true,json:async()=>({ok:true})}}};
 try{await assert.rejects(syncArchives({...options,fetchImpl:async()=>({ok:false})}));assert.equal((await syncArchives(options)).uploaded,1);assert.equal((await syncArchives(options)).uploaded,0);assert.equal(calls,1);assert.equal((await syncArchives({...options,now:now+86400001})).uploaded,1);}finally{rmSync(root,{recursive:true,force:true});}
});
