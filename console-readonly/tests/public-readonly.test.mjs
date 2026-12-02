import test from 'node:test';
import assert from 'node:assert/strict';
import {createReadonly,routeFor} from '../server/public-readonly/proxy.mjs';
const cookie='agent_monitor_session='+'a'.repeat(43);
test('only fixed read routes are accepted',()=>{
 for(const p of ['/overview','/runs','/web-projects','/agents/consumer/admin/runs','/agents/meeting/logs?level=warn'])assert.equal(routeFor('/api/console'+p),p);
 for(const p of ['/agents/consumer/restart','/agents/contract/admin/config','/agents/meeting/admin/jobs/x/result','/overview?url=http://localhost','/agents/consumer/logs?level=all&level=error','/%2e%2e/overview','/../../overview','/agents/unknown/admin/runs'])assert.equal(routeFor('/api/console'+p),null,p);
});
async function fixture(t,options={}){let authCalls=0,reads=0;const server=createReadonly({fetcher:async()=>{authCalls++;return new Response('{}',{status:200})},read:async()=>{reads++;return JSON.stringify({version:1,routes:{'/overview':{at:new Date().toISOString(),data:{version:1}}}})},...options});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));return {url:'http://127.0.0.1:'+server.address().port+'/api/console/overview',counts:()=>({authCalls,reads})};}
test('anonymous and mutations never read snapshot or call upstream',async t=>{const f=await fixture(t);assert.equal((await fetch(f.url)).status,401);assert.equal((await fetch(f.url,{method:'POST',headers:{Cookie:cookie}})).status,405);assert.deepEqual(f.counts(),{authCalls:0,reads:0});});
test('existing valid monitor session returns fresh no-store snapshot',async t=>{const f=await fixture(t);const r=await fetch(f.url,{headers:{Cookie:cookie}});assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'private, no-store');assert.deepEqual(await r.json(),{version:1});});
test('expired or revoked session cannot read snapshot',async t=>{const f=await fixture(t,{fetcher:async()=>new Response('{}',{status:401})});assert.equal((await fetch(f.url,{headers:{Cookie:cookie}})).status,401);assert.equal(f.counts().reads,0);});
test('auth failures fail closed',async t=>{const f=await fixture(t,{fetcher:async()=>new Response('{}',{status:503})});assert.equal((await fetch(f.url,{headers:{Cookie:cookie}})).status,503);assert.equal(f.counts().reads,0);});
test('stale snapshots are never reported live',async t=>{const f=await fixture(t,{now:()=>Date.now()+91000});assert.equal((await fetch(f.url,{headers:{Cookie:cookie}})).status,503);});
test('cross-origin and duplicate sessions rejected',async t=>{const f=await fixture(t);assert.equal((await fetch(f.url,{headers:{Cookie:cookie,Origin:'https://example.com'}})).status,403);assert.equal((await fetch(f.url,{headers:{Cookie:cookie+'; '+cookie}})).status,401);assert.equal(f.counts().reads,0);});
