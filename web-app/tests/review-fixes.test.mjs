// 评审补丁的回归测试：断言修复后的行为。对应评审报告 P1-1 … P2-6。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import {parsePacket,updateState} from '../shared/agent-monitor.ts';
import {summarizeArchive} from '../shared/usage-history.ts';
import {usageSummary,activitySummary,clampCounts,consumerHealth,COUNT_LIMIT} from '../../collector/collector.mjs';
import {syncArchives} from '../../collector/usage-archive.mjs';

const agent=id=>({id,running:true,health:'healthy',connection:'connected',pending:0,attention:0,lastSuccessAt:null,lastSuccessDate:null,taskScope:'queue',dataReadable:true,usage:null});
const packet=()=>({observedAt:Date.now(),agents:['consumer','project','contract','meeting'].map(agent)});

test('P1-1 计数超限时采集器截断，而不是让整包心跳被拒',()=>{
 const p=packet();
 p.agents[1].activity=activitySummary(Array.from({length:COUNT_LIMIT+5},()=>({sentAt:1})),'messages','sentAt');
 p.agents[2].pending=COUNT_LIMIT+1;
 assert.throws(()=>parsePacket(structuredClone(p)));
 const ok=parsePacket(clampCounts(p));
 assert.equal(ok.agents[1].activity.count,COUNT_LIMIT);
 assert.equal(ok.agents[2].pending,COUNT_LIMIT);
});

test('P1-1 不合规的 usage 被丢成 null，其余字段照常上报',()=>{
 for(const bad of [{calls:3,failures:0,unpriced:5,lowerCny:0,upperCny:0},{calls:2.5,failures:0,unpriced:0,lowerCny:0,upperCny:0},{calls:1,failures:0,unpriced:0,lowerCny:2,upperCny:1},{calls:1,failures:2,unpriced:0,lowerCny:0,upperCny:0},{calls:1,failures:0,unpriced:0,lowerCny:-1,upperCny:0}])assert.equal(usageSummary(bad),null);
 // cache 命中大于输入时只丢 details，不丢整个 usage
 const u=usageSummary({calls:1,failures:0,unpriced:0,lowerCny:0,upperCny:0,from:'2026-11-01',to:'2026-11-01',pricingSnapshot:'2026-11-01',inputTokens:1,outputTokens:1,cacheHitTokens:9,kinds:{chat:1}});
 assert.ok(u&&!u.details);
 const p=packet();p.agents[0].usage=usageSummary({calls:3,failures:0,unpriced:5,lowerCny:0,upperCny:0});
 assert.equal(parsePacket(p).agents.length,4);
 // 合规 usage 不受影响
 const good=usageSummary({calls:2,failures:1,unpriced:1,lowerCny:.1,upperCny:.2,from:'2026-11-01',to:'2026-11-02',pricingSnapshot:'2026-11-01',inputTokens:10,outputTokens:5,cacheHitTokens:3,kinds:{chat:1,search:1}});
 assert.equal(good.details.modelCalls,1);assert.equal(good.details.searchCalls,1);
 const q=packet();q.agents[0].usage=good;assert.equal(parsePacket(q).agents[0].usage.calls,2);
});

test('P1-2 同一半小时保留最差状态；恢复后不会抹掉故障',()=>{
 const base=Math.floor(Date.now()/1800000)*1800000+60000;
 const at=(m,health)=>{const p=packet();p.observedAt=base+m*60000;p.agents[0].health=health;return p};
 let s=updateState(null,at(0,'healthy'),base);
 s=updateState(s,at(5,'down'),base+5*60000);
 s=updateState(s,at(25,'healthy'),base+25*60000);
 const row=s.history.filter(x=>Math.floor(x.at/1800000)===Math.floor(base/1800000));
 assert.equal(row.length,1);
 assert.equal(row[0].states[0].health,'down');
 assert.equal(row[0].states[1].health,'healthy');
 // 下一个半小时重新计
 s=updateState(s,at(31,'healthy'),base+31*60000);
 assert.equal(s.history.at(-1).states[0].health,'healthy');
});

test('P1-3 某个月被拒收时，其他 Agent / 月份照常同步，并报告具体原因',async()=>{
 const now=Date.parse('2026-11-03T04:00:00Z');
 const root=mkdtempSync(path.join(tmpdir(),'fix-'));
 try{
  for(const rel of ['meeting-minutes/data/api-usage','消费日报代码库/runtime/usage']){const d=path.join(root,rel);mkdirSync(d,{recursive:true});writeFileSync(path.join(d,'started.json'),JSON.stringify({at:now-1000}));}
  const {privateKey}=generateKeyPairSync('ed25519');const posted=[];const stateFile=path.join(root,'s.json');
  const fetchImpl=async(_u,{body})=>{const b=JSON.parse(body);posted.push(b.agent);return b.agent==='meeting'?{ok:false,status:409,json:async()=>({error:'ledger_regression'})}:{ok:true,json:async()=>({ok:true})}};
  const err=await syncArchives({root,key:privateKey,stateFile,url:'https://monitor.auspex-ai.cn/api/usage/archive',now,fetchImpl}).catch(e=>e);
  assert.ok(err instanceof Error);
  assert.deepEqual(err.failed,[{id:'meeting/2026-11',code:'ledger_regression'}]);
  assert.equal(err.result.uploaded,1);
  assert.deepEqual(posted,['meeting','consumer']);
  const state=JSON.parse(readFileSync(stateFile,'utf8'));
  assert.ok(state['consumer/2026-11'].hash);assert.equal(state['meeting/2026-11'].hash,undefined); // 失败的月份不确认（只记退避信息），之后重试
  // 被拒收（4xx）的月份进入退避：5 分钟内不重发
  const r2=await syncArchives({root,key:privateKey,stateFile,url:'https://monitor.auspex-ai.cn/api/usage/archive',now:now+60000,fetchImpl:async()=>{throw new Error('should not be called')}});
  assert.deepEqual(r2.backoff,['meeting/2026-11']);
  // 退避结束后重试；网络异常属于临时问题：只记一条失败，本轮停止，不进入退避
  const err3=await syncArchives({root,key:privateKey,stateFile,url:'https://monitor.auspex-ai.cn/api/usage/archive',now:now+6*60000,fetchImpl:async()=>{throw new Error('down')}}).catch(e=>e);
  assert.deepEqual(err3.failed,[{id:'meeting/2026-11',code:'network_error'}]);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('P1-3 归档有时间预算，超时的月份留到下一轮，不拖慢下一次心跳',async()=>{
 const now=Date.parse('2026-11-03T04:00:00Z');
 const root=mkdtempSync(path.join(tmpdir(),'fix-'));
 try{
  for(const rel of ['meeting-minutes/data/api-usage','消费日报代码库/runtime/usage','项目管理代码库/data/api-usage']){const d=path.join(root,rel);mkdirSync(d,{recursive:true});writeFileSync(path.join(d,'started.json'),JSON.stringify({at:now-1000}));}
  const {privateKey}=generateKeyPairSync('ed25519');let t=0;
  const r=await syncArchives({root,key:privateKey,stateFile:path.join(root,'s.json'),url:'https://monitor.auspex-ai.cn/api/usage/archive',now,budgetMs:30000,clock:()=>t,fetchImpl:async()=>{t+=25000;return{ok:true,json:async()=>({ok:true})}}});
  assert.equal(r.uploaded,2);assert.equal(r.pending,1);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('P1-4 消费日报：飞书断开或有待关注任务时不再显示「运行正常」',()=>{
 assert.equal(consumerHealth(true,{ok:true,wsConnected:true,jobsNeedingAttention:0}).health,'healthy');
 assert.equal(consumerHealth(true,{ok:true,wsConnected:false,jobsNeedingAttention:0}).health,'attention');
 assert.equal(consumerHealth(true,{ok:true,wsConnected:true,jobsNeedingAttention:2}).health,'attention');
 assert.equal(consumerHealth(true,{ok:false,wsConnected:true}).health,'attention');
 assert.equal(consumerHealth(false,{ok:true,wsConnected:true}).health,'down');
 assert.equal(consumerHealth(true,{ok:true,wsConnected:true,jobsNeedingAttention:'x'}).attention,null);
});

test('P2-5 中间缺失的月份会列为 gaps，而不是被「已归档至」掩盖',()=>{
 const m=(month,through,date)=>({version:1,agent:'consumer',month,observedAt:1,meteredSince:Date.parse('2026-09-01T00:00:00Z'),through,days:[{date,usage:{calls:1,failures:0,unpriced:0,lowerCny:0,upperCny:0,details:{from:date,to:date,pricingSnapshot:'2026-09-01',inputTokens:0,outputTokens:0,cacheHitTokens:0,modelCalls:1,searchCalls:0,fetchCalls:0,otherCalls:0}}}]});
 const months=[m('2026-09','2026-09-30','2026-09-10'),m('2026-11','2026-11-03','2026-11-02')];
 assert.deepEqual(summarizeArchive(months,null,'2026-11-03').gaps,['2026-10']);
 assert.deepEqual(summarizeArchive(months,'2026-11-01','2026-11-03').gaps,[]); // 不在所选范围内的缺口不报
 const dec=Date.parse('2026-12-01T00:00:00Z');
 assert.deepEqual(summarizeArchive([{...m('2026-12','2026-12-31','2026-12-31'),meteredSince:dec},{...m('2027-01','2027-01-02','2027-01-01'),meteredSince:dec}],null,'2027-01-02').gaps,[]); // 跨年连续
 assert.deepEqual(summarizeArchive([{...m('2026-12','2026-12-31','2026-12-31'),meteredSince:dec},{...m('2027-02','2027-02-02','2027-02-01'),meteredSince:dec}],null,'2027-02-02').gaps,['2027-01']); // 跨年缺口
 assert.deepEqual(summarizeArchive([m('2026-09','2026-09-30','2026-09-10')],null,'2026-09-30').gaps,[]);
});
