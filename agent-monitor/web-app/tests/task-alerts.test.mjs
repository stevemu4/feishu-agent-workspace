import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dailyAlerts,contractAlerts,meetingAlerts} from '../../collector/task-alerts.mjs';
import {summarizeMeeting,clampCounts} from '../../collector/collector.mjs';
import {parsePacket} from '../shared/agent-monitor.ts';
import {taskGuides} from '../shared/task-alerts.ts';
const job={id:'12345678-abcd',createdAt:100,updatedAt:101,status:'failed',privateReply:true,ref:{kind:'minutes'},error:'私聊发送目标校验失败'};
const agent=(id,taskAlerts=[])=>({id,running:true,connection:'connected',health:'attention',attention:taskAlerts.length,pending:0,lastSuccessAt:null,lastSuccessDate:null,taskScope:'summary',dataReadable:true,usage:null,taskAlerts});
test('daily alerts retain issue date, ignore inactive jobs, and distinguish failure stages',()=>{
 const rows=['sent','expired','needs_review','retry_pending','delivery_uncertain'].map((status,i)=>['job'+i,{status,kind:'daily',attempts:3,date:'2026-11-24',error:{stage:'generation'}}]);
 rows.push(['other',{kind:'self-media',attempts:5}]);
 const {count,alerts}=dailyAlerts(rows);assert.equal(count,3);
 assert.deepEqual(alerts.map(x=>x.reason),['daily_uncertain','daily_generate','daily_uncertain']);
 assert.equal(alerts[0].label,'2026-11-24 消费日报');
});
test('contract alert points to a file and only the unconfirmed operation',()=>{
 const base={...job,status:'needs_review',steps:{target:{value:{fileName:'采购合同.pdf'}},card:{done:true},record:{startedAt:101}}};
 const [row]=contractAlerts([base]);assert.equal(row.reason,'contract_record');assert.equal(row.label,'采购合同.pdf');assert.match(row.ref,/^[a-f0-9]{10}$/);
 assert.equal(contractAlerts([{...base,steps:{card:{startedAt:100}}}])[0].reason,'contract_receipt');
});
test('meeting alerts match active mode and keep private content out of the packet',()=>{
 const result=summarizeMeeting({version:1,jobs:{a:job,b:{...job,privateReply:false},c:{...job,status:'sent',outcome:'report'}}},true);
 assert.equal(result.taskAlerts.length,1);assert.equal(result.taskAlerts[0].reason,'meeting_target');
 assert.equal(meetingAlerts([{...job,error:'secret content'}])[0].reason,'meeting_failed');
 assert.equal(meetingAlerts([{...job,status:'uncertain'}])[0].reason,'meeting_uncertain');
});
test('legacy heartbeat and per-agent reason allowlists, combined size budget',()=>{
 const rows=meetingAlerts([job]);const project=agent('project');delete project.taskAlerts;
 const p={observedAt:1000,agents:[agent('consumer'),project,agent('contract'),agent('meeting',rows)]};
 assert.equal(parsePacket(p).agents.length,4);p.agents[0].taskAlerts=rows;p.agents[0].attention=1;assert.throws(()=>parsePacket(p));
 assert.ok(taskGuides[rows[0].reason][1]);delete p.agents[0].taskAlerts;
 const oversized={agents:[{id:'meeting',attention:9,taskAlerts:Array.from({length:6},()=>({label:'名'.repeat(1000)}))}]};
 assert.ok(Buffer.byteLength(JSON.stringify(clampCounts(oversized)))<=16000);assert.equal(oversized.agents[0].attention,9);
});
