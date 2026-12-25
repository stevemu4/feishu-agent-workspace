import test from 'node:test';
import assert from 'node:assert/strict';
import {projectAlerts} from './project-alerts.mjs';
import {dailyAlerts} from './task-alerts.mjs';
test('unresolved outside-chat failures persist across midnight, once per group',()=>{
 const rows=['2026-12-23','2026-12-24'].map(d=>['p:'+d,{reason:'bot_outside_chat',count:3}]);
 const r=projectAlerts(rows,'/nonexistent',Date.parse('2026-12-25T01:00:00+08:00'));
 assert.equal(r.attention,1);assert.equal(r.projectAlerts[0].date,'2026-12-24');
});
test('missed reports and permission blocks are visible immediately',()=>{
 const j={kind:'daily',date:'2026-12-24',attempts:1,error:{stage:'delivery'}};
 for(const x of [{status:'expired',missed:true},{status:'retry_pending',deliveryBlocked:true}])
   assert.equal(dailyAlerts([['daily:2026-12-24:id',{...j,...x}]]).alerts[0].reason,'daily_send');
});

import {summarizeMeeting} from './collector.mjs';
test('do not hide a pending receipt when the bot is removed',()=>{
 const now=Date.now();
 const rows=[['p:2026-12-24',{reason:'bot_outside_chat',count:1,delivery:{startedAt:now}}]];
 assert.equal(projectAlerts(rows,'/nonexistent',now).projectAlerts[0].reason,'delivery_unconfirmed');
});
test('a completed resubmission clears only a definite rejection',()=>{
 const rejected={status:'failed',deliveryRejected:true,resolvedAt:Date.now()};
 const result=summarizeMeeting({version:1,jobs:{a:rejected,b:{...rejected,status:'uncertain'},c:{status:'failed'}}},false);
 assert.equal(result.attention,2);assert.equal(result.taskAlerts.length,2);
});
