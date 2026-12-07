import test from 'node:test';
import assert from 'node:assert/strict';
import {applyRuntime,activitySummary} from '../../collector/collector.mjs';
import {validUsage} from '../shared/usage.ts';
import {parsePacket} from '../shared/agent-monitor.ts';
const usage={calls:0,failures:0,unpriced:0,lowerCny:0,upperCny:0,from:'2026-10-22',to:'2026-10-22',pricingSnapshot:'2026-10-20',inputTokens:0,outputTokens:0,cacheHitTokens:0,kinds:{}};
test('collector requires current process and fresh telemetry; preserves disconnected state',()=>{
 const agent={running:true,dataReadable:true,attention:0,connection:'unknown',health:'limited',usage:null};
 const snapshot={version:1,pid:3,observedAt:100000,meteredSince:90000,connection:'connected',usage};
 applyRuntime(agent,snapshot,{pid:4,now:100001});assert.equal(agent.connection,'unknown');
 applyRuntime(agent,snapshot,{pid:3,now:170000});assert.equal(agent.connection,'unknown');
 applyRuntime(agent,snapshot,{pid:3,now:100001});assert.equal(agent.health,'healthy');assert.ok(validUsage(agent.usage));
 applyRuntime(agent,{...snapshot,connection:'disconnected'},{pid:3,now:100001});assert.equal(agent.health,'attention');
});
test('historical business counts never become API calls; packet rejects private activity fields',()=>{
 const activity=activitySummary([{sentAt:'2026-10-20T00:00:00Z'},{sentAt:'2026-10-22T00:00:00Z'}],'messages','sentAt');assert.equal(activity.count,2);assert.equal(activity.lastAt,Date.parse('2026-10-22T00:00:00Z'));
 const agents=['consumer','project','contract'].map(id=>({id,running:true,health:'limited',connection:'unknown',pending:0,attention:0,lastSuccessAt:null,lastSuccessDate:null,taskScope:'queue',dataReadable:true,usage:null}));
 agents[1].activity=activity;const packet={observedAt:Date.now(),agents};assert.equal(parsePacket(packet).agents[1].activity.count,2);
 agents[1].activity.text='PRIVATE';assert.throws(()=>parsePacket(packet));
});
