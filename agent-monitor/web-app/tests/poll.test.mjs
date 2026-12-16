import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchJSON} from '../shared/poll.ts';
import {snapshotState,heartbeatState} from '../shared/monitor-view.ts';
test('collector crosses 180 seconds without a response; page remains current',()=>{
 const data={serverTime:200000,receivedAt:22000,freshness:'fresh'};
 assert.equal(heartbeatState({...data,loadedAt:0,now:0}).nextChangeIn,2001);
 assert.equal(snapshotState(data,0,2000).expired,false);
 assert.deepEqual(snapshotState(data,0,5000),{expired:true,pageStale:false,now:205000});
});
test('timeout covers pending body and a retry is independent',async t=>{
 const owner=new AbortController();
 t.mock.method(global,'fetch',async(_url,{signal})=>({ok:true,json:()=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))}));
 await assert.rejects(fetchJSON('/status',owner.signal,()=>{},5),{name:'AbortError'});
 assert.equal(owner.signal.aborted,false);
 global.fetch.mock.mockImplementation(async()=>Response.json({ok:true}));
 assert.deepEqual(await fetchJSON('/status',owner.signal,()=>{}),{ok:true});
});
test('late response on old range cannot overwrite current data or redirect',async t=>{
 const old=new AbortController();let release,redirects=0;
 t.mock.method(global,'fetch',()=>new Promise(resolve=>{release=resolve}));
 const pending=fetchJSON('/old',old.signal,()=>redirects++);old.abort();
 release(new Response(null,{status:401}));
 await assert.rejects(pending,{name:'AbortError'});assert.equal(redirects,0);
});
