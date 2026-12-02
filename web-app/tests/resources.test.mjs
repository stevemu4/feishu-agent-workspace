import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cpuCounters,cpuPercent,memoryUsage,diskUsage} from '../../collector/resources.mjs';
import {parsePacket,updateState} from '../shared/agent-monitor.ts';
const packet=()=>({observedAt:100000,agents:['consumer','project','contract','meeting'].map(id=>({id,running:true,health:'healthy',connection:'connected',pending:0,attention:0,lastSuccessAt:null,lastSuccessDate:null,taskScope:'queue',dataReadable:true,usage:null}))});
const resources=()=>({sampledAt:100000,cpu:{cores:2,usedPercent:12.5,sampleSeconds:1},memory:{totalBytes:4096,usedBytes:1024,availableBytes:3072},disk:{totalBytes:10000,usedBytes:2000,availableBytes:7500}});
test('Linux CPU sample excludes double counted guest ticks and includes IO wait as idle',()=>{
 const a=cpuCounters('cpu 100 20 30 400 50 10 10 0 100 20\ncpu0 1');
 const b=cpuCounters('cpu 110 20 30 470 60 10 10 10 110 20');
 assert.deepEqual(a,{total:620,idle:450});assert.equal(cpuPercent(a,b),20);
 assert.throws(()=>cpuPercent(a,a));assert.throws(()=>cpuPercent(b,a));assert.throws(()=>cpuCounters('cpu 1 nope'));
});
test('memory uses MemAvailable, not merely free RAM; disk respects reserved blocks',()=>{
 assert.deepEqual(memoryUsage('MemTotal: 4096 kB\nMemFree: 512 kB\nMemAvailable: 3072 kB'),{totalBytes:4194304,usedBytes:1048576,availableBytes:3145728});
 assert.throws(()=>memoryUsage('MemTotal: 4096 kB'));assert.throws(()=>memoryUsage('MemTotal: 1 kB\nMemAvailable: 2 kB'));
 assert.deepEqual(diskUsage({blocks:100,bfree:80,bavail:75,bsize:4096}),{totalBytes:409600,usedBytes:81920,availableBytes:307200});
});
test('old collector packets remain accepted and resources survive storage',()=>{
 assert.equal(parsePacket(packet()).resources,undefined);
 const p={...packet(),resources:resources()};assert.deepEqual(updateState(null,parsePacket(p),100000).packet.resources,p.resources);
 p.resources.cpu=null;p.resources.disk=null;assert.equal(parsePacket(p).resources.cpu,null);
});
test('reject malformed, stale, impossible and private resource fields',()=>{
 for(const mutate of [r=>r.cpu.usedPercent=101,r=>r.cpu.usedPercent=NaN,r=>r.cpu.cores=0,r=>r.cpu.command='secret',r=>r.memory.usedBytes=5000,r=>r.disk.availableBytes=-1,r=>r.sampledAt=100001,r=>r.sampledAt=89999,r=>r.hostname='private',r=>delete r.memory]){
  const r=resources();mutate(r);assert.throws(()=>parsePacket({...packet(),resources:r}));
 }
});
