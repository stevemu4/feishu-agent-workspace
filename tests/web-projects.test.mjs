import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {webProjectReader} from '../server/web-projects.mjs';
import {createGateway} from '../server/gateway.mjs';
const snapshot={version:1,observedAt:new Date().toISOString(),projects:[{id:'auspex'},{id:'workshop'}]};
test('website reader coalesces concurrent requests, expires cache and does not mask failures',async()=>{
 let count=0,now=0,fail=false;
 const read=webProjectReader({now:()=>now,execute:async(file,args)=>{count++;assert.equal(file,'/usr/bin/sudo');assert.deepEqual(args,['-n','/usr/bin/python3','-I','/opt/agent-console/server/web_projects.py']);await new Promise(r=>setTimeout(r,5));if(fail)throw Error('offline');return {stdout:JSON.stringify(snapshot)}}});
 await Promise.all([read(),read(),read()]);assert.equal(count,1);
 now=59000;await read();assert.equal(count,1);
 now=60001;fail=true;await assert.rejects(read());assert.equal(count,2);
 fail=false;assert.deepEqual(await read(),snapshot);assert.equal(count,3);
});
test('website route requires gateway auth, rejects origins, writes and arbitrary queries',async t=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'web-projects-test-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 let calls=0;const token='x'.repeat(40);
 const gateway=createGateway({token,agents:[],directory,port:0,webProjects:async()=>{calls++;return snapshot}});
 await gateway.listen();t.after(()=>new Promise(r=>gateway.server.close(r)));
 const base='http://127.0.0.1:'+gateway.server.address().port;
 assert.equal((await fetch(base+'/web-projects')).status,401);
 assert.equal((await fetch(base+'/web-projects',{headers:{Authorization:'Bearer '+token,Origin:'https://example.com'}})).status,403);
 assert.equal((await fetch(base+'/web-projects',{method:'POST',headers:{Authorization:'Bearer '+token}})).status,405);
 assert.equal((await fetch(base+'/web-projects?url=other',{headers:{Authorization:'Bearer '+token}})).status,400);
 const response=await fetch(base+'/web-projects',{headers:{Authorization:'Bearer '+token}});assert.deepEqual(await response.json(),snapshot);assert.equal(calls,1);
});
