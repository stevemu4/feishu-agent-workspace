import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {generateKeyPairSync} from 'node:crypto';
import {buildArchives,syncArchives} from '../../collector/usage-archive.mjs';
import {summarizeArchive,mergeUsageMonth} from '../shared/usage-history.ts';
import {coverageWarnings} from '../shared/monitor-view.ts';
const now=Date.parse('2026-11-09T04:00:00Z');
const url='https://monitor.auspex-ai.cn/api/usage/archive';
function setup(){const root=fs.mkdtempSync(path.join(os.tmpdir(),'monitor-release-'));for(const rel of ['meeting-minutes/data/api-usage','消费日报代码库/runtime/usage','项目管理代码库/data/api-usage','合同审阅代码库/data/api-usage']){const dir=path.join(root,rel);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'started.json'),JSON.stringify({at:now-1000}));}return root;}

test('object-specific 503 does not block other agents and is retried without false acknowledgement',async()=>{
 const root=setup();const {privateKey}=generateKeyPairSync('ed25519');const stateFile=path.join(root,'sync.json');
 try{for(let i=0;i<3;i++){
  const seen=[];const result=await syncArchives({root,key:privateKey,stateFile,url,now:now+i*60000,fetchImpl:async(_,{body})=>{const {agent}=JSON.parse(body);seen.push(agent);return agent==='meeting'?{ok:false,status:503,json:async()=>({error:'storage_unavailable'})}:{ok:true,status:200,json:async()=>({ok:true})};}}).catch(e=>e);
  assert.equal(result.failed[0].id,'meeting/2026-11');
  if(i===0)assert.deepEqual(seen,['meeting','consumer','project','contract']);
  const state=JSON.parse(fs.readFileSync(stateFile));assert.equal(state['meeting/2026-11'],undefined);assert.ok(state['consumer/2026-11']);
 }}finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('persistent rotation advances even when timeout consumes the entire run budget',async()=>{
 const root=setup();const {privateKey}=generateKeyPairSync('ed25519');const stateFile=path.join(root,'sync.json');
 try{const seen=[];for(let i=0;i<4;i++){
  let clock=0;const e=await syncArchives({root,key:privateKey,stateFile,url,now:now+i*60000,budgetMs:1000,clock:()=>clock,fetchImpl:async(_,{body})=>{seen.push(JSON.parse(body).agent);clock+=1000;throw Error('timeout');}}).catch(e=>e);
  assert.equal(e.failed.length,1);assert.equal(e.result.pending,3);
 }assert.deepEqual(seen,['meeting','consumer','project','contract']);
 const state=JSON.parse(fs.readFileSync(stateFile));assert.deepEqual(Object.keys(state),['__scheduler']);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('all failing objects stay bounded by max attempts',async()=>{
 const root=setup();const {privateKey}=generateKeyPairSync('ed25519');
 try{let calls=0;const e=await syncArchives({root,key:privateKey,stateFile:path.join(root,'sync.json'),url,now,maxUploads:2,fetchImpl:async()=>{calls++;return{ok:false,status:503,json:async()=>({})};}}).catch(e=>e);assert.equal(calls,2);assert.equal(e.result.pending,2);}finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('missing unuploaded files stay unverified; uploaded cloud history survives empty local month',()=>{
 const root=setup();
 try{const dir=path.join(root,'消费日报代码库/runtime/usage');fs.writeFileSync(path.join(dir,'started.json'),JSON.stringify({at:Date.parse('2026-09-01T00:00:00Z')}));
 const file=path.join(dir,'2026-10-15.jsonl');fs.writeFileSync(file,JSON.stringify({at:Date.parse('2026-10-15T01:00:00Z'),kind:'chat',ok:true,estimate:{lower:1,upper:1}})+'\n');
 const before=buildArchives(root,now).archives.find(x=>x.agent==='consumer'&&x.month==='2026-10');fs.unlinkSync(file);
 const after=buildArchives(root,now).archives.filter(x=>x.agent==='consumer').map(x=>({...x,observedAt:now}));
 const result=summarizeArchive(after,'2026-09-01','2026-11-09');assert.equal(result.completeness,'unverified');assert.equal(result.usage.calls,0);assert.match(coverageWarnings(result,{from:'2026-09-01',to:'2026-11-09'}).join(' '),/完整性未核实/);
 const merged=mergeUsageMonth({...before,observedAt:now-1000},after.find(x=>x.month==='2026-10'));assert.equal(merged.days[0].usage.calls,1);
 // Older API responses without the completeness field must also fail closed in the UI.
 assert.match(coverageWarnings({availableFrom:'2026-09-01',through:'2026-11-09'},{from:'2026-09-01',to:'2026-11-09'}).join(' '),/完整性未核实/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('pre-meter day count is limited to the selected range',()=>{
 const warnings=coverageWarnings({availableFrom:'2026-11-08',through:'2026-11-09'},{from:'2026-10-01',to:'2026-10-31'});assert.match(warnings[0],/31 天/);
});
