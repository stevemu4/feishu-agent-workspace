import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {storageRoot,fileStore} from '../lib/file-store.ts';
test('production disk storage requires explicit absolute configuration; cloud remains default',()=>{
 assert.equal(storageRoot({NODE_ENV:'production',MONITOR_LOCAL_DATA:'1'}),null);
 assert.equal(storageRoot({MONITOR_STORAGE:'cloud',MONITOR_DATA_DIR:'/tmp/data'}),null);
 assert.throws(()=>storageRoot({MONITOR_STORAGE:'filesystem'}));
 assert.throws(()=>storageRoot({MONITOR_STORAGE:'filesystem',MONITOR_DATA_DIR:'relative'}));
 assert.throws(()=>storageRoot({MONITOR_STORAGE:'typo'}));
 assert.equal(storageRoot({MONITOR_STORAGE:'filesystem',MONITOR_DATA_DIR:'/tmp/monitor'}),'/tmp/monitor');
});
test('disk data persists, updates atomically, lists keys and keeps owner-only file permissions',async()=>{
 const root=await mkdtemp(join(tmpdir(),'monitor-store-'));try{
  const s=fileStore(root);assert.equal(await s.read('auth/admin.json'),null);
  await s.write('auth/admin.json',{credentialVersion:'first'});await s.write('usage/v1/consumer/2026-11.json',{calls:3});
  assert.deepEqual(await fileStore(root).read('auth/admin.json'),{credentialVersion:'first'});
  assert.equal((await stat(join(root,'auth/admin.json'))).mode&0o777,0o600);
  await s.write('auth/admin.json',{credentialVersion:'second'});assert.deepEqual(await s.read('auth/admin.json'),{credentialVersion:'second'});
  await writeFile(join(root,'auth/admin.json.tmp-test'),'incomplete');
  assert.deepEqual(await s.listKeys('auth/'),['auth/admin.json']);assert.equal((await s.listKeys('usage/v1/')).length,1);
  for(const key of ['../escape','/absolute','auth/../../escape','auth\\escape'])await assert.rejects(()=>s.write(key,{}));
  await s.remove('auth/admin.json');await s.remove('auth/admin.json');assert.equal(await s.read('auth/admin.json'),null);
 }finally{await rm(root,{recursive:true,force:true})}
});
