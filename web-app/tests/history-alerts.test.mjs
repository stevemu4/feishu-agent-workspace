import test from 'node:test';
import assert from 'node:assert/strict';
import {issueStatus,HISTORY_BUCKET_MS as slot} from '../shared/history-alerts.ts';
import {updateState} from '../shared/agent-monitor.ts';

const healthy={id:'project',running:true,health:'healthy',dataReadable:true,connection:'connected',attention:0};
const project={project:'春季上新',ref:'a'.repeat(24),date:'2026-11-24',reason:'bot_outside_chat'};
const affected={...healthy,health:'attention',attention:1,projectAlerts:[project]};
const at=1000*slot;
const push=(state,agent,t)=>updateState(state,{agents:[agent],observedAt:t},t);
const sample=state=>state.history.at(-1).states[0];

test('one slot retains distinct issues across recovery, replay and an intervening outage',()=>{
 let s=push(null,affected,at);
 s=push(s,{...healthy,health:'down',running:false},at+1);
 s=push(s,{...affected,projectAlerts:[{...project,date:'2026-11-25'}]},at+2);
 s=push(s,affected,at+3);
 s=push(s,healthy,at+4);
 assert.equal(sample(s).health,'down');
 assert.deepEqual(sample(s).issues.map(x=>x.kind),['project','system','project']);
 assert.equal(push(s,healthy,at+3),s);
 s=push(s,healthy,at+slot);
 assert.equal(s.history.length,2);
 assert.equal(sample(s).issues,undefined);
});
test('legacy evidence remains unknown; partial and capped lists stay marked',()=>{
 let s=push(null,affected,at);
 delete sample(s).issues;
 s=push(s,healthy,at+1);
 assert.equal(sample(s).issues,undefined);
 s=push(s,{...affected,attention:2},at+2);
 assert.ok(sample(s).legacy&&sample(s).incomplete);
 for(let i=0;i<40;i++)s=push(s,{...affected,projectAlerts:[{...project,ref:i.toString(16).padStart(24,'0')}]},at+3+i);
 assert.equal(sample(s).issues.length,32);
 assert.ok(sample(s).incomplete);
});
test('same-name projects and different dates are separate; stale and incomplete data cannot resolve tasks',()=>{
 const row={kind:'project',...project};
 assert.match(issueStatus(row,affected).text,/仍需处理/);
 assert.match(issueStatus(row,{...affected,projectAlerts:[{...project,reason:'delivery_unconfirmed'}]}).action,/群搜索/);
 for(const patch of [{ref:'b'.repeat(24)},{date:'2026-11-25'}])
   assert.match(issueStatus(row,{...affected,projectAlerts:[{...project,...patch}]}).text,/已无此项/);
 assert.match(issueStatus(row,{...healthy,projectHistory:[{...project,closedAt:at}]}).text,/已结项/);
 for(const agent of [undefined,{...healthy,dataReadable:false},{...affected,attention:2,projectAlerts:[]}])
   assert.match(issueStatus(row,agent).text,/待核实|无法确认/);
});
test('consumer, contract and meeting keep their own task identity and current guidance',()=>{
 for(const [id,reason] of [['consumer','daily_send'],['contract','contract_receipt'],['meeting','meeting_export']]){
   const task={ref:'0abc0001',at:at-1,label:'演示事项',reason};
   const a={...healthy,id,health:'attention',taskAlerts:[task],attention:1};
   const row=sample(push(null,a,at)).issues[0];
   assert.deepEqual(row,{kind:'task',...task});
   assert.match(issueStatus(row,a).text,/仍需处理/);
   assert.ok(issueStatus(row,a).action);
   assert.match(issueStatus(row,{...healthy,id}).text,/已无此项/);
   assert.match(issueStatus({...row,ref:''},a).text,/无法确认/);
 }
 const row={kind:'system',reason:'connection'};
 assert.match(issueStatus(row,{...healthy,connection:'unknown'}).text,/待核实/);
 assert.match(issueStatus(row,healthy).text,/已恢复/);
});
