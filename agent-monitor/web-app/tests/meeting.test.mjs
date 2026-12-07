import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePacket} from '../shared/agent-monitor.ts';
import {parseUsageMonth} from '../shared/usage-history.ts';
import {summarizeMeeting,applyRuntime} from '../../collector/collector.mjs';
const packet=()=>({observedAt:Date.now(),agents:['consumer','project','contract','meeting'].map(id=>({id,running:true,health:'limited',connection:'unknown',pending:0,attention:0,lastSuccessAt:null,lastSuccessDate:null,taskScope:'summary',dataReadable:true,usage:null}))});
test('four-agent packet accepts meeting aggregates; old three-agent collector remains compatible',()=>{
 const p=packet();p.agents[3].activity={kind:'meetings',count:2,lastAt:null};assert.equal(parsePacket(p).agents.length,4);
 p.agents.pop();assert.equal(parsePacket(p).agents.length,3);
 p.agents[2].id='meeting';assert.throws(()=>parsePacket(p));
 for(const mutate of [p=>p.agents[3].id='unknown',p=>p.agents[3].id='consumer',p=>p.agents[3].document='private']){const p=packet();mutate(p);assert.throws(()=>parsePacket(p));}
});
test('meeting metrics count only current delivery mode, distinguish reports and notices, and preserve failures',()=>{
 const jobs={a:{privateReply:false,status:'failed'},b:{privateReply:true,status:'sent',outcome:'report'},c:{privateReply:true,status:'sent',outcome:'notice'},d:{privateReply:true,status:'uncertain'},e:{privateReply:true,status:'queued'},f:{privateReply:true,status:'sent',outcome:'report',completedAt:1000,document:'private'}};
 const result=summarizeMeeting({version:1,jobs},true);
 assert.equal(result.activity.count,2);assert.equal(result.lastSuccessAt,1000);assert.equal(result.attention,1);assert.equal(result.pending,1);
 assert.doesNotMatch(JSON.stringify(result),/private|document|actorId|chatId/);
 assert.equal(summarizeMeeting({version:1,jobs:{old:jobs.b}},true).lastSuccessAt,null);
 assert.equal(summarizeMeeting({version:1,jobs},false).attention,1);
 assert.throws(()=>summarizeMeeting({version:1,jobs:{bad:{privateReply:true,status:'bad'}}},true));
});
test('meeting snapshot cannot become healthy on wrong PID or stale data',()=>{
 const a={running:true,dataReadable:true,attention:0,health:'limited',connection:'unknown'};
 const snap={version:1,pid:4,observedAt:100000,connection:'connected'};
 applyRuntime(a,snap,{pid:5,now:100001});assert.equal(a.connection,'unknown');
 applyRuntime(a,snap,{pid:4,now:170001});assert.equal(a.connection,'unknown');
 applyRuntime(a,snap,{pid:4,now:100001});assert.equal(a.health,'healthy');
});
test('meeting usage archive permits a new zero-call meter without inventing historical usage',()=>{
 const now=Date.now(),date=new Date(now+8*3600000).toISOString().slice(0,10);
 const archive={version:1,agent:'meeting',month:date.slice(0,7),observedAt:now,meteredSince:now,through:date,days:[]};
 assert.deepEqual(parseUsageMonth(archive,now).days,[]);
 assert.throws(()=>parseUsageMonth({...archive,meetingText:'private'},now));
});
