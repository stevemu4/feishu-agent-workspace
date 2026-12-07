import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DailySummaryRunner} from '../src/feishu/dailySummaryRunner.ts';
function setup(t:any){
 const dir=mkdtempSync(join(tmpdir(),'console-project-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const project={id:'console-project',chatId:'oc_test',active:true,name:'测试项目',milestones:[]};
 let marked:any,generated=0,refreshes=0,mutations=0;const sent:string[]=[],uuids:string[]=[];
 const runner=new DailySummaryRunner({timeZone:'Asia/Shanghai',targetMinutes:0,retentionDays:30,stateFile:join(dir,'retries.json')},{
 store:{listActiveProjects:async()=>[project],getProject:async()=>project} as any,
 archive:{getDailySummaryRun:async()=>marked,getLatestDailySummaryRun:async()=>undefined,listByLocalDate:async()=>[{id:'m1',chatId:project.chatId,senderId:'test',text:'项目进展',sentAt:new Date().toISOString()}],markDailySummaryRun:async(r:any)=>{marked=r;},pruneMessagesBefore:async()=>{}} as any,
 summarizer:{summarize:async()=>{generated++;return {summary:'已完成提案',updates:[],pendingConfirmations:[]};}},notifier:{sendGroupMessage:async(c,_t,_m,o)=>{sent.push(c);uuids.push(o?.uuid||'');}},processor:{} as any,listMembers:async()=>[],syncProject:async()=>{mutations++;},refreshMessages:async()=>{refreshes++;}
 });return {runner,sent,uuids,state:()=>({marked,generated,refreshes,mutations})};
}
test('preview does not send, refresh archive, write tables, or consume scheduled summary',async t=>{
 const s=setup(t);const result=await s.runner.runManual('console-project',{preview:true,requestId:'console-preview-0001'});
 assert.equal(result.status,'preview');assert.deepEqual(s.sent,[]);assert.deepEqual(s.state(),{marked:undefined,generated:1,refreshes:0,mutations:0});
});
test('formal manual summary uses a distinct delivery and leaves nightly summary due',async t=>{
 const s=setup(t);assert.equal((await s.runner.runManual('console-project',{preview:false,requestId:'console-formal-0001'})).status,'completed_manual');
 assert.equal(s.state().marked,undefined);assert.equal((await s.runner.runDue())[0].status,'completed');assert.equal(s.sent.length,2);assert.notEqual(s.uuids[0],s.uuids[1]);
 assert.equal((await s.runner.runDue())[0].status,'already_completed');assert.equal(s.sent.length,2);
});
