import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseServiceStatus,applyRuntime} from './collector.mjs';
test('Linux running/failed and macOS running service states',()=>{
 assert.deepEqual(parseServiceStatus('MainPID=123\nActiveState=active\n'),{running:true,pid:123});
 assert.deepEqual(parseServiceStatus('MainPID=0\nActiveState=failed\n'),{running:false,pid:0});
 assert.deepEqual(parseServiceStatus('service = {\n\tstate = running\n\tpid = 456\n}'),{running:true,pid:456});
});
test('wrong PID and stale snapshot never report connected',()=>{
 const a={running:true,connection:'unknown',dataReadable:true};
 const snap={version:1,pid:123,observedAt:100000,connection:'connected'};
 applyRuntime(a,snap,{pid:124,now:100000});assert.equal(a.connection,'unknown');
 applyRuntime(a,snap,{pid:123,now:180000});assert.equal(a.connection,'unknown');
 applyRuntime(a,snap,{pid:123,now:100001});assert.equal(a.connection,'connected');assert.equal(a.health,'healthy');
});
