import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
import {DailySummaryRunner} from '../src/feishu/dailySummaryRunner.ts';
import {canManageProjectInGroup} from '../src/feishu/privateReminder.ts';
function fixture(t:any){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'daily-retry-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return path.join(dir,'retry.json');}
function dependencies(){
 const project={id:'p',chatId:'c',name:'test',active:true,milestones:[]};
 return {store:{listActiveProjects:async()=>[project],getProject:async()=>project},archive:{getDailySummaryRun:async()=>undefined,getLatestDailySummaryRun:async()=>undefined,listByLocalDate:async()=>[{id:'m',chatId:'c',text:'test',senderId:'u'}],pruneMessagesBefore:async()=>{},markDailySummaryRun:async()=>{}},summarizer:{summarize:async()=>({summary:'fixed summary',updates:[],pendingConfirmations:[]})},notifier:{sendGroupMessage:async(..._args:any[])=>{}},processor:{},listMembers:async()=>[],syncProject:async()=>{}};
}
const start=Date.parse('2026-09-20T10:30:00Z');
const config=(stateFile:string)=>({stateFile,timeZone:'Asia/Shanghai',targetMinutes:0,retentionDays:30});
test('restart retains backoff and maximum three attempts',async t=>{
 const file=fixture(t),deps=dependencies();let calls=0;
 deps.summarizer.summarize=async()=>{calls++;throw new Error('fake unavailable');};
 for(const minutes of [0,1,11,12,32,60])await new DailySummaryRunner(config(file),deps as any).runDue(() => new Date(start+minutes*60000));
 assert.equal(calls,3);
});
test('retry after restart sends frozen content without another inference',async t=>{
 const file=fixture(t),deps=dependencies();let calls=0;const texts:string[]=[];
 deps.summarizer.summarize=async()=>({summary:`inference-${++calls}`,updates:[],pendingConfirmations:[]});
 deps.notifier.sendGroupMessage=async(_chat,text)=>{texts.push(text);if(texts.length===1)throw new Error('ambiguous timeout');};
 await new DailySummaryRunner(config(file),deps as any).runDue(() => new Date(start));
 await new DailySummaryRunner(config(file),deps as any).runDue(() => new Date(start+11*60000));
 assert.equal(calls,1);assert.equal(texts.length,2);assert.equal(texts[0],texts[1]);
});
test('waking after dedupe safety window never blindly sends again',async t=>{
 const file=fixture(t),deps=dependencies();let sends=0;
 deps.notifier.sendGroupMessage=async()=>{sends++;throw new Error('ambiguous timeout');};
 await new DailySummaryRunner(config(file),deps as any).runDue(() => new Date(start));
 const result=await new DailySummaryRunner(config(file),deps as any).runDue(() => new Date(start+61*60000));
 assert.equal(sends,1);assert.equal(result[0].status,'delivery_needs_review');
});
test('actual auto-create entry rejects ordinary first sender and allows group owner',async()=>{
 const source=fs.readFileSync(new URL('../src/feishu/main.ts',import.meta.url),'utf8');
 const code=source.slice(source.indexOf('async function ensureProjectForMessage('),source.indexOf('async function preloadProjectTemplate('));
 let project:any;
 const context=vm.createContext({feishuConfig:{projectAutoCreate:true,reminderOperatorIds:new Set()},canManageProjectInGroup,loadChatDirectoryEntry:async()=>({ownerId:'owner'}),safeLoadChatName:async()=> 'group',DEFAULT_TEMPLATE_ID:'t',store:{getProjectByChatId:async()=>project,hasClosedProject:async(chatId:string)=>chatId==="finished",createProjectFromTemplate:async(p:any)=>{project=p;}}});
 vm.runInContext(stripTypeScriptTypes(code),context);
 await context.ensureProjectForMessage({chatId:'finished',senderId:'owner'});assert.equal(project,undefined);
 await context.ensureProjectForMessage({chatId:'group',senderId:'member'});assert.equal(project,undefined);
 await context.ensureProjectForMessage({chatId:'group',senderId:'owner'});assert.equal(project.ownerId,'owner');
});
test('corrupted retry file fails closed instead of resetting the daily cap',t=>{
 const file=fixture(t);fs.writeFileSync(file,JSON.stringify({version:1,entries:[['p:2026-09-20',{count:'bad'}]]}));
 assert.throws(()=>new DailySummaryRunner(config(file),dependencies() as any),/状态损坏/);
});


test('legacy empty delivery retries are completed silently after upgrading', async t => {
 const file=fixture(t), deps=dependencies();
 fs.writeFileSync(file,JSON.stringify({version:1,entries:[['p:2026-09-20',{
   count:1,nextAt:start+10*60000,
   delivery:{text:'旧版本空日报',kind:'empty',startedAt:start,messageCount:0,updates:0}
 }]]}));
 let recorded:any;
 deps.notifier.sendGroupMessage=async()=>{assert.fail('must not resend an empty card');};
 deps.summarizer.summarize=async()=>{assert.fail('must not call model for an empty retry');};
 deps.archive.markDailySummaryRun=async function(run?:any){recorded=run;};
 const result=await new DailySummaryRunner(config(file),deps as any).runDue(()=>new Date(start+11*60000));
 assert.equal(result[0].status,'skipped_empty');
 assert.equal(recorded.messageCount,0);
 assert.equal(recorded.coveredThrough,new Date(start).toISOString());
 assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')).entries,[]);
});
