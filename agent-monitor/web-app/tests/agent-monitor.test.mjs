import {test} from 'node:test';import assert from 'node:assert/strict';import {generateKeyPairSync,sign}from'node:crypto';
import{parsePacket,validSignature,signingMessage,updateState,freshness}from'../shared/agent-monitor.ts';
const packet=()=>({observedAt:Date.now(),agents:['consumer','project','contract'].map(id=>({id,running:true,health:'limited',connection:'unknown',pending:0,attention:0,lastSuccessAt:null,lastSuccessDate:null,taskScope:'queue',dataReadable:true,usage:null}))});
test('collector signatures authenticate exact payload and purpose',()=>{const {publicKey,privateKey}=generateKeyPairSync('ed25519');const key=publicKey.export({type:'spki',format:'pem'});const b=JSON.stringify(packet());const signature=sign(null,signingMessage(b),privateKey).toString('base64url');assert.equal(validSignature(b,signature,key),true);assert.equal(validSignature(b+' ',signature,key),false);assert.equal(validSignature(b,null,key),false);assert.equal(validSignature(b,sign(null,Buffer.from(b),privateKey).toString('base64url'),key),false)});
test('private fields, duplicate and missing agents are rejected',()=>{for(const change of[p=>p.apiKey='private',p=>p.agents[0].rawLog='private',p=>p.agents.pop(),p=>p.agents[1].id='consumer',p=>p.agents[0].pending=-1]){const p=packet();change(p);assert.throws(()=>parsePacket(p))}assert.deepEqual(parsePacket(packet()).agents.length,3)});
test('stale observations and future clock skew rejected, replay cannot refresh',()=>{const p=packet();const t=p.observedAt;const one=updateState(null,p,t+1000);assert.equal(one.receivedAt,t);assert.equal(updateState(one,p,t+5000),one);assert.equal(freshness(one.receivedAt,t+180001),'stale');assert.throws(()=>updateState(null,p,t+120001));assert.throws(()=>updateState(null,p,t-30001));assert.equal(freshness(null),'missing')});
test('24h samples bounded; same half-hour replaces one sample',()=>{let state=null;const p=packet();for(let i=0;i<200;i++){p.observedAt=Date.now()+i*600000;state=updateState(state,structuredClone(p),p.observedAt)}assert.ok(state.history.length<=48);assert.ok(state.history.every(x=>x.at>p.observedAt-86400000));assert.deepEqual(state.history.at(-1).states,p.agents.map(a=>({id:a.id,health:a.health})))});
test('legacy website observations are discarded from private monitor state',()=>{const p=packet();p.website={ok:true,checkedAt:Date.now(),httpStatus:200};const parsed=parsePacket(p);assert.equal('website' in parsed,false);assert.equal('website' in updateState(null,parsed).packet,false);assert.equal(parsed.agents.length,3)});
import {recentFailureReasons} from '../../collector/project-alerts.mjs';
test('failure reasons bind to one project and date, latest error wins',()=>{
 const stamp=Date.parse('2026-11-24T18:30:00+08:00') * 1000;
 const block=(id,code)=>['daily summary project failed {', "  projectId: '"+id+"',","  chatId: 'internal',","  error: 'example feishuCode="+code+" sample text'",'}'];
 const journal=[...block('A',230002),...block('B',230002),...block('B',10)].map(MESSAGE=>JSON.stringify({MESSAGE,_PID:'12',__REALTIME_TIMESTAMP:String(stamp)})).join('\n');
 assert.deepEqual([...recentFailureReasons(journal)],[['A:2026-11-24','bot_outside_chat'],['B:2026-11-24','retry_exhausted']]);
});
test('project warnings are optional and only accept bounded display fields',()=>{
 const p=packet(),a=p.agents[1];a.attention=1;
 a.projectAlerts=[{project:'测试项目',date:'2026-11-24',reason:'bot_outside_chat'}];
 assert.deepEqual(parsePacket(p).agents[1].projectAlerts,a.projectAlerts);
 a.projectAlerts[0].rawLog='private';assert.throws(()=>parsePacket(p));
 delete a.projectAlerts;assert.doesNotThrow(()=>parsePacket(p));
});
