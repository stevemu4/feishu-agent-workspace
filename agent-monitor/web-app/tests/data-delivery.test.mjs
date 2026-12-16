import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePacket} from '../shared/agent-monitor.ts';
import {dailyAlerts,contractAlerts} from '../../collector/task-alerts.mjs';
import {consumerHealth,contractNeedsAttention,reviewActivity} from '../../collector/collector.mjs';
const now=Date.parse('2026-12-16T16:05:00Z');
const packet=()=>({observedAt:now,agents:['consumer','project','contract','meeting'].map(id=>({
 id,running:true,health:'limited',connection:'unknown',pending:0,attention:0,lastSuccessAt:null,lastSuccessDate:null,
 taskScope:'summary',dataReadable:true,usage:null
}))});
test('schedule and delivery scope are optional, agent-specific and allowlisted',()=>{
 const p=packet(),[consumer,,,meeting]=p.agents;
 assert.equal(parsePacket(p).agents[3].deliveryMode,undefined);
 for(const deliveryMode of ['private','group']){
  meeting.deliveryMode=deliveryMode;
  Object.assign(consumer,consumerHealth(true,{dailyTime:'11:59',ok:true,wsConnected:true,jobsNeedingAttention:0}));
  const parsed=parsePacket(p);
  assert.equal(parsed.agents[3].deliveryMode,deliveryMode);
  assert.equal(parsed.agents[0].dailyTime,'11:59');
 }
 for(const fields of [{dailyTime:'12:00'},{dailyTime:'10:65'},{dailyTime:'10:00',dailyScheduleInvalid:true},{deliveryMode:'private'},{consoleReceipts:[]}]){
  const invalid=packet();Object.assign(invalid.agents[0],fields);assert.throws(()=>parsePacket(invalid));
 }
 const unknown=consumerHealth(true,{dailyTime:'',dailyScheduleIssue:'invalid'});
 assert.equal(unknown.dailyScheduleInvalid,true);assert.equal(unknown.dailyTime,undefined);
 assert.equal(consumerHealth(true,{}).dailyTime,undefined);
});
test('uncertain daily issues persist across noon until receipt is resolved',()=>{
 const rows=['needs_review','delivery_uncertain','expired','not_received','sent'].map(status=>[status,{kind:'daily',status,sendingAt:now,attempts:1}]);
 const {alerts,count}=dailyAlerts(rows);assert.equal(count,3);
 assert.ok(alerts.every(row=>row.reason==='daily_uncertain'));
});
test('review activity deduplicates archive retries, alerts include failed notices and local fallback',()=>{
 const rows=['help','ignored','failure','unparsed','failed_notified','delivered'].map(outcome=>({status:'done',outcome}));
 rows.push({status:'done',outcome:'delivered',archive:{degraded:true,recordId:'sensitive'}});
 assert.equal(rows.filter(contractNeedsAttention).length,4);
 const alerts=contractAlerts(rows);assert.deepEqual(alerts.map(a=>a.reason),['contract_failed','contract_unparsed','contract_notified','contract_degraded']);
 assert.ok(!JSON.stringify(alerts).includes('sensitive'));
 const item={messageId:'a',status:'summarized',createdAt:now};
 assert.deepEqual(reviewActivity([item,item,{...item,status:'failure',messageId:'b'}]),{kind:'reviews',count:1,lastAt:now});
});
