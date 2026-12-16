import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {projectAlerts} from '../../collector/project-alerts.mjs';
import {parsePacket,updateState} from '../shared/agent-monitor.ts';
test('only explicit closures archive project alerts, even after retry cleanup',t=>{
 const root=mkdtempSync(join(tmpdir(),'closure-monitor-'));t.after(()=>rmSync(root,{recursive:true,force:true}));mkdirSync(join(root,'data'));
 const today='2026-11-24', now=Date.parse(today+'T11:00:00Z');
 writeFileSync(join(root,'data/feishu-store.json'),JSON.stringify({projects:{p:{id:'p',name:'同名',active:false,closure:{at:now,alerts:[{date:today,reason:'bot_outside_chat'}]}},q:{id:'q',name:'同名',active:true},r:{id:'r',active:false,name:'旧绑定'}}}));
 const rows=['p','q','r'].map(id=>[id+':'+today,{count:3}]);const state=projectAlerts(rows,root,now);
 assert.equal(state.attention,2);assert.equal(state.projectHistoryCount,1);assert.equal(state.projectHistory[0].reason,'bot_outside_chat');
 assert.deepEqual(projectAlerts([],root,now+86400000).projectHistory,state.projectHistory);
 const packet={observedAt:now,agents:['consumer','project','contract','meeting'].map(id=>({id,running:true,health:'healthy',connection:'connected',pending:0,attention:0,lastSuccessAt:null,lastSuccessDate:null,dataReadable:true,taskScope:'summary',usage:null,...(id==='project'?state:{})}))};
 assert.doesNotThrow(()=>parsePacket(packet));
 const previous=structuredClone(packet), ref=state.projectHistory[0].ref;
 previous.agents[1].projectAlerts=[{ref,project:'同名',date:today,reason:'bot_outside_chat'}];delete previous.agents[1].projectHistory;
 packet.agents[1].projectHistory[0].reason='retry_exhausted';previous.observedAt--;
 assert.equal(updateState(updateState(null,previous,now),packet,now).packet.agents[1].projectHistory[0].reason,'bot_outside_chat');
 packet.agents[1].projectHistory[0].by='private';assert.throws(()=>parsePacket(packet));
});

test('old unconfirmed deliveries are never also presented as running',()=>{
 const now=Date.parse('2026-12-16T11:00:00Z');
 const result=projectAlerts([['p:2026-12-16',{count:1,delivery:{startedAt:now-50*60000}}],['q:2026-12-16',{count:1}]],'/nonexistent-test',now);
 assert.equal(result.pending,1);
 assert.equal(result.attention,1);
 assert.equal(result.projectAlerts[0].reason,'delivery_unconfirmed');
});

test('a known missing bot is actionable on first failure even during backoff',()=>{
 const now=Date.parse('2026-12-16T11:00:00Z');
 const result=projectAlerts([['p:2026-12-16',{count:1,nextAt:now+60000,reason:'bot_outside_chat'}]],'/nonexistent-test',now);
 assert.equal(result.pending,0);
 assert.equal(result.attention,1);
 assert.equal(result.projectAlerts[0].reason,'bot_outside_chat');
});
