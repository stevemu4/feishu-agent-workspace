// v2 独立复核 F1–F5 的回归测试。前三项改写自复核附带的 repro（原断言错误行为，这里断言期望行为）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {generateKeyPairSync} from 'node:crypto';
import {buildArchives,syncArchives} from '../../collector/usage-archive.mjs';
import {activitySummary,maxOf} from '../../collector/collector.mjs';
import {summarizeArchive} from '../shared/usage-history.ts';
import {verdictFor,coverageWarnings} from '../shared/monitor-view.ts';

const URL_='https://monitor.auspex-ai.cn/api/usage/archive';

test('F3 六个月份被永久拒收，后面的 Agent 第一轮就能同步；拒收月份进入退避，不再每轮占满额度',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'v2-starve-'));
 try{
  const meeting=path.join(root,'meeting-minutes/data/api-usage'),consumer=path.join(root,'消费日报代码库/runtime/usage');
  fs.mkdirSync(meeting,{recursive:true});fs.mkdirSync(consumer,{recursive:true});
  for(const month of ['06','07','08','09','10','11']){const date=`2026-${month}-01`;fs.writeFileSync(path.join(meeting,date+'.jsonl'),JSON.stringify({at:Date.parse(date+'T01:00:00Z'),kind:'chat',ok:true})+'\n');}
  const now=Date.parse('2026-11-09T04:00:00Z');
  fs.writeFileSync(path.join(consumer,'started.json'),JSON.stringify({at:now-1000}));
  const {privateKey}=generateKeyPairSync('ed25519');const stateFile=path.join(root,'sync.json');
  const run=async at=>{const posted=[];const out=await syncArchives({root,key:privateKey,stateFile,url:URL_,now:at,fetchImpl:async(_u,{body})=>{const b=JSON.parse(body);posted.push(b.agent+'/'+b.month);return b.agent==='meeting'?{ok:false,status:409,json:async()=>({error:'ledger_regression'})}:{ok:true,json:async()=>({ok:true})}}}).catch(e=>e);return{posted,out}};
  // 第 1 轮：轮转 + 最新月优先，consumer 第二个就被处理
  const r1=await run(now);
  assert.deepEqual(r1.posted.slice(0,3),['meeting/2026-11','consumer/2026-11','meeting/2026-10']);
  assert.equal(r1.posted.length,6);
  // 第 2 轮（1 分钟后）：已拒收的 5 个月在退避；只剩第 1 轮没轮到的 meeting/2026-06
  const r2=await run(now+60000);
  assert.deepEqual(r2.posted,['meeting/2026-06']);
  assert.equal(r2.out.result.backoff.length,5);
  // 第 3 轮：全部在退避，没有请求
  const r3=await run(now+120000);
  assert.deepEqual(r3.posted,[]);assert.equal(r3.out.backoff.length,6);
  // 退避到期（>5 分钟）后再试一次；连续失败的退避时间翻倍
  const r4=await run(now+6*60000);
  assert.equal(r4.posted.filter(x=>x.startsWith('meeting')).length,6);
  const state=JSON.parse(fs.readFileSync(stateFile,'utf8'));assert.equal(state['meeting/2026-11'].fails,2);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('F3 时间预算约束进行中的请求：单次超时不超过剩余预算',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'v2-budget-'));
 try{
  const dir=path.join(root,'消费日报代码库/runtime/usage');fs.mkdirSync(dir,{recursive:true});
  const now=Date.parse('2026-11-09T04:00:00Z');fs.writeFileSync(path.join(dir,'started.json'),JSON.stringify({at:Date.parse('2026-08-01T00:00:00Z')}));
  const {privateKey}=generateKeyPairSync('ed25519');let t=0;const seen=[];
  // 原生 AbortSignal.timeout 没有公开时长，这里通过 clock 推进验证：剩余不足 1 秒就不再发起
  const r=await syncArchives({root,key:privateKey,stateFile:path.join(root,'s.json'),url:URL_,now,budgetMs:30000,clock:()=>t,fetchImpl:async(_u,{body})=>{seen.push(JSON.parse(body).month);t+=14500;return{ok:true,json:async()=>({ok:true})}}});
  assert.equal(seen.length,3);assert.equal(r.uploaded,3);assert.equal(r.pending,1); // 0→14.5s→29s→剩 1s 不足
  // 5xx 隔离处理，轮转位置持久化；不把失败对象记成已同步
  const e=await syncArchives({root,key:privateKey,stateFile:path.join(root,'s2.json'),url:URL_,now,fetchImpl:async()=>({ok:false,status:503,json:async()=>({})})}).catch(x=>x);
  assert.equal(e.failed.length,4);assert.equal(e.result.pending,0);
  const transientState=JSON.parse(fs.readFileSync(path.join(root,'s2.json'),'utf8'));
  assert.ok(transientState.__scheduler);assert.equal(transientState['consumer/2026-11'],undefined);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('F5 中间没有调用的月份也会生成归档，不再被当成缺档',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'v2-gap-'));
 try{
  const dir=path.join(root,'消费日报代码库/runtime/usage');fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'started.json'),JSON.stringify({at:Date.parse('2026-09-01T00:00:00Z')}));
  const now=Date.parse('2026-11-09T04:00:00Z');
  const {archives}=buildArchives(root,now);
  assert.deepEqual(archives.map(x=>x.month),['2026-09','2026-10','2026-11']);
  assert.equal(archives[1].through,'2026-10-31');assert.deepEqual(archives[1].days,[]);
  const result=summarizeArchive(archives.map(x=>({...x,observedAt:now})),null,'2026-11-09');
  assert.deepEqual(result.gaps,[]);assert.equal(result.usage.calls,0);
  // 真正没上传的月份仍然报缺档
  const partial=summarizeArchive(archives.filter(x=>x.month!=='2026-10').map(x=>({...x,observedAt:now})),null,'2026-11-09');
  assert.deepEqual(partial.gaps,['2026-10']);
  // 跨年连续
  fs.writeFileSync(path.join(dir,'started.json'),JSON.stringify({at:Date.parse('2026-11-20T00:00:00Z')}));
  assert.deepEqual(buildArchives(root,Date.parse('2027-02-03T04:00:00Z')).archives.map(x=>x.month),['2026-11','2026-12','2027-01','2027-02']);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('F4 20 万条活动记录不再抛 RangeError，计数和最近时间照常生成',()=>{
 const rows=Array.from({length:200000},(_,i)=>({sentAt:i+1}));
 const a=activitySummary(rows,'messages','sentAt');
 assert.equal(a.count,200000);assert.equal(a.lastAt,200000);
 assert.equal(maxOf([]),-Infinity);assert.equal(maxOf([3,9,2]),9);
});

const all=s=>['消费日报','项目管理','合同审阅','会议纪要'].map((name,i)=>({name,status:s[i]}));
const ctx={hasData:true,error:false,hasPacket:true,expired:false};

test('F1 旧版三 Agent 数据包：会议纪要缺失时不说「都正常」',()=>{
 const v=verdictFor({...ctx,agents:all(['healthy','healthy','healthy','missing'])});
 assert.equal(v.text,'会议纪要等待接入，其余 3 个运行正常。');assert.equal(v.tone,'wait');
 assert.doesNotMatch(v.text,/都在正常运行/);
});

test('F1 结论句覆盖每一个 Agent，且只有全部健康才说都正常',()=>{
 assert.deepEqual(verdictFor({...ctx,agents:all(['healthy','healthy','healthy','healthy'])}),{tone:'ok',text:'4 个 Agent 都在正常运行。'});
 assert.deepEqual(verdictFor({...ctx,agents:all(['healthy','down','attention','limited'])}),{tone:'bad',text:'项目管理进程离线，合同审阅需要关注，会议纪要等待验证，其余 1 个运行正常。'});
 assert.equal(verdictFor({...ctx,agents:all(['attention','attention','missing','unknown'])}).text,'消费日报、项目管理需要关注，合同审阅等待接入，会议纪要状态未知。');
 assert.equal(verdictFor({...ctx,agents:all(['healthy','loading','healthy','healthy'])}).text,'项目管理状态未知，其余 3 个运行正常。'); // 未列出的状态也不会被算成正常
 assert.equal(verdictFor({...ctx,expired:true,agents:all(['healthy','healthy','healthy','healthy'])}).tone,'bad');
 assert.equal(verdictFor({...ctx,hasData:false,agents:[]}).tone,'quiet');
});

test('F2 所选日期早于计量起点时，覆盖判断报出缺口（卡片、费用表、合计共用这一判断）',()=>{
 const archive={availableFrom:'2026-11-08',through:'2026-11-09',gaps:[]};
 assert.deepEqual(coverageWarnings(archive,{from:'2026-11-03',to:'2026-11-09'}),['2026-11-08 才开始计量，所选范围内有 5 天尚未计量','仅汇总已保存记录，完整性未核实']);
 assert.deepEqual(coverageWarnings(archive,{from:null,to:'2026-11-09'}),['仅汇总已保存记录，完整性未核实']); // 「全部」从计量开始算，不算缺口
 assert.deepEqual(coverageWarnings(archive,{from:'2026-11-08',to:'2026-11-09'}),['仅汇总已保存记录，完整性未核实']);
 assert.equal(coverageWarnings({...archive,through:'2026-11-07',gaps:['2026-10']},{from:'2026-11-08',to:'2026-11-09'},true).length,4);
});
