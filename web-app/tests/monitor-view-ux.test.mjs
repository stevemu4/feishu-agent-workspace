import test from 'node:test';
import assert from 'node:assert/strict';
import {coverageIssues,coverageWarnings,INTEGRITY_NOTE,selectionFor,alignDates,relativeAge,rangeLabel} from '../shared/monitor-view.ts';
const archive={availableFrom:'2026-11-01',through:'2026-11-24',gaps:[],usage:{unpriced:0}};
const range={from:'2026-11-05',to:'2026-11-24'};
test('baseline uncertainty stays separate from actionable issues',()=>{
  assert.deepEqual(coverageIssues(archive,range),[]);
  assert.deepEqual(coverageWarnings(archive,range),[INTEGRITY_NOTE]);
  assert.equal(coverageIssues({...archive,usage:{unpriced:1}},range).length,1);
  assert.equal(coverageIssues({...archive,gaps:['2026-10']},{from:'2026-10-01',to:'2026-11-30'},true).length,4);
});
test('URL selections reject impossible and future dates',()=>{
  const read=s=>selectionFor(new URLSearchParams(s),'2026-11-24');
  assert.equal(read('range=custom&from=2026-02-30&to=2026-03-05').range,'7d');
  assert.equal(read('range=custom&from=2026-11-24&to=2026-11-25').range,'7d');
  assert.equal(read('range=custom&from=2026-11-24&to=2026-11-24').range,'custom');
  assert.equal(rangeLabel(read('range=all')),'累计估算');
});
test('moving either endpoint preserves a usable date range',()=>{
  assert.deepEqual(alignDates('2026-11-01','2026-11-20','from','2026-12-02','2026-11-24'),{from:'2026-11-24',to:'2026-11-24'});
  assert.deepEqual(alignDates('2026-11-08','2026-11-20','to','2026-11-05','2026-11-24'),{from:'2026-11-05',to:'2026-11-05'});
});
test('relative heartbeat age changes at exact display boundaries',()=>{
  assert.deepEqual([-1,5000,60000,3600000].map(relativeAge),['刚刚收到','5 秒前收到','1 分钟前收到','1 小时前收到']);
});

import {snapshotState,heartbeatLabel,verdictParts} from '../shared/monitor-view.ts';
test('page sync age preserves independently confirmed heartbeat state',()=>{
  const loadedAt=5000, serverTime=900000;
  for(const freshness of ['fresh','stale']){
    const data={serverTime,receivedAt:serverTime-(freshness==='fresh'?1000:200000),freshness};
    assert.equal(snapshotState(data,loadedAt,loadedAt+89999).pageStale,false);
    assert.deepEqual(snapshotState(data,loadedAt,loadedAt+180001),{now:serverTime,pageStale:true,expired:freshness==='stale'});
    assert.match(heartbeatLabel(true,true,freshness==='stale',true,true),freshness==='fresh'?/上次同步时心跳有效/:/上次同步时心跳已过期/);
  }
  assert.equal(heartbeatLabel(false,false,false,false,true),'暂时无法读取');
  assert.equal(heartbeatLabel(true,false,false,false,false),'等待首次心跳');
});
test('custom link dates follow the archive API year and calendar bounds',()=>{
  for(const day of ['2025-00-01','2025-13-01','1999-12-31','2025-02-29']){
    assert.deepEqual(selectionFor(new URLSearchParams({range:'custom',from:day,to:'2026-11-01'}),'2026-11-24'),{range:'7d'});
  }
});
test('verdict links use the affected agent ID independently of its display name',()=>{
  const result=verdictParts({hasData:true,error:false,hasPacket:true,expired:false,agents:[{id:'project',name:'新版项目名',status:'attention'}]});
  assert.deepEqual(result.segments[0],{agent:'project',name:'新版项目名'});
});
