// UX logic introduced by the experience pass. Pure functions only; the UI reads everything from these.
import test from 'node:test';
import assert from 'node:assert/strict';
import {verdictFor,verdictParts,statusLevel,coverageIssues,coverageWarnings,INTEGRITY_NOTE,rangeLabel,formatAge,correctRange,heartbeatState} from '../shared/monitor-view.ts';

const ctx={hasData:true,error:false,hasPacket:true,expired:false};
const named=s=>[['consumer','消费日报'],['project','项目管理'],['contract','合同审阅'],['meeting','会议纪要']].map(([id,name],i)=>({id,name,status:s[i]}));

test('verdict segments read exactly like the plain sentence and name every agent as a link target',()=>{
 for(const s of [['healthy','healthy','healthy','healthy'],['healthy','down','attention','limited'],['attention','attention','missing','unknown'],['healthy','loading','healthy','healthy']]){
  const parts=verdictParts({...ctx,agents:named(s)});
  const text=parts.segments.map(x=>'text' in x?x.text:x.name).join('');
  assert.equal(text,verdictFor({...ctx,agents:named(s)}).text);
  const links=parts.segments.filter(x=>'agent' in x).map(x=>x.agent);
  assert.deepEqual(links.sort(),named(s).filter(a=>a.status!=='healthy').map(a=>a.id).sort());
 }
 assert.equal(verdictParts({...ctx,expired:true,agents:named(['down','down','down','down'])}).segments.length,1);
});

test('one colour family per meaning: stale reads as down everywhere, loading is neutral',()=>{
 assert.equal(statusLevel('stale'),statusLevel('down'));
 assert.equal(statusLevel('healthy'),'ok');assert.equal(statusLevel('attention'),'warn');
 for(const s of ['limited','missing','unknown'])assert.equal(statusLevel(s),'wait');
 assert.equal(statusLevel('loading'),'none');
});

test('a complete archive raises no issue; the standing caveat is not an issue',()=>{
 const archive={availableFrom:'2026-11-01',through:'2026-11-24',gaps:[]};
 assert.deepEqual(coverageIssues(archive,{from:'2026-11-18',to:'2026-11-24'}),[]);
 assert.deepEqual(coverageWarnings(archive,{from:'2026-11-18',to:'2026-11-24'}),[INTEGRITY_NOTE]);
 assert.equal(coverageIssues(archive,{from:'2026-10-25',to:'2026-11-24'}).length,1);
 assert.equal(coverageIssues({...archive,gaps:['2026-10']},{from:null,to:'2026-11-24'}).length,1);
 assert.equal(coverageIssues(archive,{from:'2026-11-18',to:'2026-11-24'},true).length,1);
 assert.deepEqual(coverageIssues(null,{to:'2026-11-24'}),[]);
});

test('every cost figure carries its period',()=>{
 assert.equal(rangeLabel({range:'7d'}),'近 7 天估算');
 assert.equal(rangeLabel({range:'30d'}),'近 30 天估算');
 assert.equal(rangeLabel({range:'all'}),'累计估算');
 assert.equal(rangeLabel({range:'custom',from:'2026-11-03',to:'2026-11-09'}),'11/3–11/9 估算');
 assert.equal(rangeLabel({range:'custom',from:'2026-11-03',to:'2026-11-03'}),'11/3 估算');
 assert.equal(rangeLabel(null),'API 费用');
});

test('relative age is calm: no second-by-second counting',()=>{
 assert.equal(formatAge(0),'刚刚');assert.equal(formatAge(44000),'刚刚');
 assert.equal(formatAge(60000),'1 分钟前');assert.equal(formatAge(150000),'2 分钟前');assert.equal(formatAge(181000),'3 分钟前');
 assert.equal(formatAge(2*3600000),'2 小时前');assert.equal(formatAge(-5),'刚刚');
});

test('date range corrects itself instead of erroring',()=>{
 const today='2026-11-24';
 assert.deepEqual(correctRange('2026-11-20','2026-11-10',today,'from'),{from:'2026-11-20',to:'2026-11-20'});
 assert.deepEqual(correctRange('2026-11-20','2026-11-10',today,'to'),{from:'2026-11-10',to:'2026-11-10'});
 assert.deepEqual(correctRange('2026-11-01','2026-12-31',today,'to'),{from:'2026-11-01',to:today});
 assert.deepEqual(correctRange('2026-11-01','2026-11-05',today,'from'),{from:'2026-11-01',to:'2026-11-05'});
});

test('freshness wakes exactly at the next boundary, and reproduces the old expiry rules',()=>{
 const serverTime=Date.parse('2026-11-24T10:10:00Z'),loadedAt=1_000_000;
 // heartbeat 20 s old at load: flips at 160 s; snapshot flips at 90 s; whichever first.
 let s=heartbeatState({serverTime,receivedAt:serverTime-20000,loadedAt,now:loadedAt});
 assert.equal(s.expired,false);assert.equal(s.nextChangeIn,90001);
 s=heartbeatState({serverTime,receivedAt:serverTime-20000,loadedAt,now:loadedAt+90001});
 assert.equal(s.expired,true);
 // heartbeat already 170 s old: flips in ~10 s, before the snapshot limit.
 s=heartbeatState({serverTime,receivedAt:serverTime-170000,loadedAt,now:loadedAt});
 assert.equal(s.nextChangeIn,10001);
 assert.equal(heartbeatState({serverTime,receivedAt:serverTime-170000,loadedAt,now:loadedAt+10001}).expired,true);
 // also wakes at the next half-hour slot so the ribbon can advance (10:10 → 10:30 = 20 min)
 const late=heartbeatState({serverTime,receivedAt:serverTime,loadedAt:serverTime,now:serverTime+185000});
 assert.equal(late.expired,true);assert.equal(late.nextChangeIn,20*60000-185000);
 assert.equal(heartbeatState({serverTime,receivedAt:null,loadedAt,now:loadedAt}).expired,false);
});

test('review fix: page-connection loss and collector silence are told apart',async()=>{
 const {parseSelection:_p}=await import('../shared/monitor-view.ts');void _p;
 const serverTime=Date.parse('2026-11-24T10:10:00Z'),loadedAt=1_000_000;
 // heartbeat arrived just before the fetch, then only this page stops syncing for 90.001 s
 const page=heartbeatState({serverTime,receivedAt:serverTime,loadedAt,now:loadedAt+90001});
 assert.equal(page.expired,true);assert.equal(page.reason,'page');
 // the page is syncing fine, but the collector has been silent for over 3 minutes
 const collector=heartbeatState({serverTime,receivedAt:serverTime-181000,loadedAt,now:loadedAt});
 assert.equal(collector.reason,'collector');
 assert.equal(heartbeatState({serverTime,receivedAt:serverTime,loadedAt,now:loadedAt}).reason,null);
 const v=verdictFor({...ctx,expired:true,expiredReason:'page',syncedAt:'18:30:12',agents:named(['healthy','healthy','healthy','healthy'])});
 assert.equal(v.text,'页面和监控站的连接中断了，下面是 18:30:12 同步的记录。');assert.equal(v.tone,'wait');
 assert.match(verdictFor({...ctx,expired:true,expiredReason:'collector',agents:named(['healthy','healthy','healthy','healthy'])}).text,/心跳中断/);
});

test('review fix: the cost period round-trips through the URL and rejects junk',async()=>{
 const {parseSelection,selectionQuery}=await import('../shared/monitor-view.ts');
 const today='2026-11-24',P=q=>new URLSearchParams(q);
 for(const s of [{range:'7d'},{range:'30d'},{range:'all'},{range:'custom',from:'2026-01-01',to:'2026-01-05'}])
  assert.deepEqual(parseSelection(P(selectionQuery(s)),today),s);
 assert.equal(selectionQuery({range:'7d'}),'');
 for(const q of ['range=nope','range=custom','range=custom&from=2026-01-05&to=2026-01-01','range=custom&from=2026-02-30&to=2026-03-01','range=custom&from=2026-11-01&to=2026-12-01'])
  assert.deepEqual(parseSelection(P(q),today),{range:'7d'},q);
});
