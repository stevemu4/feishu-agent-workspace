import test from 'node:test';
import assert from 'node:assert/strict';
import {monitorPath,loginPath} from '../shared/navigation.ts';
test('only known monitor pages, filters and calendar dates survive authentication',()=>{
 const path='/agents?range=custom&from=2025-01-02&to=2025-01-04&filter=attention';
 assert.equal(monitorPath(path+'#project'),path+'#project');
 assert.equal(loginPath('/agents',{range:'30d',filter:'wait',text:'private'}),'/login?next='+encodeURIComponent('/agents?range=30d&filter=wait'));
 for(const value of ['https://example.invalid','//example.invalid','/agents/../','/api/status','/login',undefined,['/agents']])assert.equal(monitorPath(value),'/');
 assert.equal(monitorPath('/access?range=invalid&filter=attention'),'/access');
 assert.equal(monitorPath('/agents?range=custom&from=2025-02-31&to=2025-03-20'),'/agents');
});
