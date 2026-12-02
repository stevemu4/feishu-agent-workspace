import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import http from 'node:http';
import {createRequire} from 'node:module';
import * as lark from '@larksuiteoapi/node-sdk';
import {startWsWatchdog} from '../src/ws-watchdog.js';
const require=createRequire(import.meta.url);
const {WebSocketServer}=require(require.resolve('ws',{paths:[require.resolve('@larksuiteoapi/node-sdk')]}));
const logger=Object.fromEntries(['trace','debug','info','warn','error','fatal'].map(k=>[k,()=>{}]));

test('watchdog resets grace after recovery, trusts actual socket status, and exits once on stalled reconnect',()=>{
 let time=0,state='connecting';const exits=[],events=[],health=[];
 const w=startWsWatchdog({client:{getConnectionStatus:()=>({state})},now:()=>time,timeoutMs:100,markHealth:k=>health.push(k),logEvent:(e,v)=>events.push([e,v]),exit:c=>exits.push(c)});
 try{
 time=99;w.check();assert.deepEqual(exits,[]);
 state='connected';w.check();time=9999;w.check();assert.deepEqual(exits,[]);
 state='reconnecting';w.check();assert.equal(health.at(-1),'wsDisconnected');
 time=10050;state='connected';w.check();assert.equal(health.at(-1),'ws');
 time=10100;state='reconnecting';w.check();time=10199;w.check();assert.deepEqual(exits,[]);
 time=10200;w.check();w.check();assert.deepEqual(exits,[75]);
 assert.equal(events.at(-1)[1].disconnectedMs,100);
 }finally{w.stop();}
});
test('failed and unreadable SDK states also trigger bounded recovery',()=>{
 for(const state of ['failed','idle','throw']){
 let time=0,exitCode;const w=startWsWatchdog({client:{getConnectionStatus:()=>{if(state==='throw')throw Error();return {state};}},now:()=>time,timeoutMs:10,markHealth:()=>{},logEvent:()=>{},exit:c=>{exitCode=c;}});
 time=10;w.check();assert.equal(exitCode,75);w.stop();
 }
});

test('real SDK handshake without open/error remains pending; independent watchdog exits child',async()=>{
 const sockets=new Set();let upgrades=0;
 const server=http.createServer();server.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));});
 server.on('upgrade',()=>{upgrades++;}); // Accept TCP but never finish WebSocket handshake.
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const sdk=require.resolve('@larksuiteoapi/node-sdk');
 const watchdog=new URL('../src/ws-watchdog.js',import.meta.url).href;
 const script=`import lark from ${JSON.stringify(sdk)};import {startWsWatchdog} from ${JSON.stringify(watchdog)};
 const logger=Object.fromEntries(['trace','debug','info','warn','error','fatal'].map(k=>[k,()=>{}]));
 const client=new lark.WSClient({appId:'cli_0000000000000000',appSecret:'test',logger,httpInstance:{request:async()=>({code:0,data:{URL:'ws://127.0.0.1:${server.address().port}/?device_id=1&service_id=1',ClientConfig:{PingInterval:1,ReconnectCount:-1,ReconnectInterval:1,ReconnectNonce:0}}})}});
 startWsWatchdog({client,markHealth:()=>{},logEvent:(e,v)=>console.log(JSON.stringify({e,...v})),intervalMs:20,timeoutMs:400});
 await client.start({eventDispatcher:new lark.EventDispatcher({logger})});`;
 const child=spawn(process.execPath,['--input-type=module','-e',script],{stdio:['ignore','pipe','pipe']});let out='',err='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);
 const kill=setTimeout(()=>child.kill('SIGKILL'),5000);
 try{const [code]=await once(child,'exit');assert.equal(code,75,err);assert.equal(upgrades,1);assert.match(out,/watchdog_restart/);assert.match(out,/connecting/);}
 finally{clearTimeout(kill);for(const s of sockets)s.destroy();await new Promise(r=>server.close(r));}
});

test('real SDK detects a silent peer, reconnects, and keeps idle healthy sockets alive',async()=>{
 const server=new WebSocketServer({host:'127.0.0.1',port:0});await once(server,'listening');
 let connections=0,reconnected=0;const sockets=new Set();
 server.on('connection',socket=>{connections++;const first=connections===1;sockets.add(socket);socket.on('close',()=>sockets.delete(socket));socket.on('message',data=>{if(!first)socket.send(data);});});
 // The SDK owns an unexposed cache-sweeper interval; capture it for test cleanup.
 const intervals=[],originalSetInterval=globalThis.setInterval;
 globalThis.setInterval=(...args)=>{const timer=originalSetInterval(...args);intervals.push(timer);return timer;};
 let client;
 try { client=new lark.WSClient({appId:'cli_0000000000000000',appSecret:'test',logger,wsConfig:{pingTimeout:0.08},onReconnected:()=>reconnected++,httpInstance:{request:async()=>({code:0,data:{URL:`ws://127.0.0.1:${server.address().port}/?device_id=1&service_id=1`,ClientConfig:{PingInterval:0.15,ReconnectCount:-1,ReconnectInterval:0.01,ReconnectNonce:0}}})}}); } finally {globalThis.setInterval=originalSetInterval;}
 try{
 await client.start({eventDispatcher:new lark.EventDispatcher({logger})});
 const deadline=Date.now()+2500;while(reconnected===0&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20));
 assert.equal(reconnected,1);assert.equal(connections,2);
 await new Promise(r=>setTimeout(r,500));assert.equal(connections,2);assert.equal(client.getConnectionStatus().state,'connected');
 }finally{for(const timer of intervals)clearInterval(timer);client.close({force:true});for(const s of sockets)s.terminate();await new Promise(r=>server.close(r));}
});
