import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileConfirmationStore } from "../src/adapters/fileConfirmationStore.ts";
import { InMemoryTableStore } from "../src/adapters/inMemoryTableStore.ts";
import { ConfirmationCenter, type ConfirmationBackend } from "../src/core/confirmationCenter.ts";
import { validConfirmationDate, normalizeConfirmationCandidates, partitionDailyConfirmations, parseConfirmationCommand } from "../src/core/confirmation.ts";
import { ConfirmationBitable, buildConfirmedFields, compareConfirmation, snapshotConfirmedFields } from "../src/feishu/confirmationBitable.ts";
import { ConfirmationController } from "../src/feishu/confirmationController.ts";
import { withProjectMutation } from "../src/core/projectMutationQueue.ts";
import { buildConfirmationCard } from "../src/feishu/confirmationCards.ts";
import { FileMessageArchive } from "../src/adapters/fileMessageArchive.ts";
import { MessageProcessor } from "../src/core/messageProcessor.ts";
import { DailySummaryRunner } from "../src/feishu/dailySummaryRunner.ts";

const scope={actorId:"pm",chatId:"chat",direct:false};
const message={id:"source1",chatId:"chat",senderId:"member",senderName:"张三",sentAt:"2026-09-06T03:00:00Z",text:"设计稿可能推迟到 9 月 12 日"};
async function fixture(t: any,backend?: ConfirmationBackend) {
  const dir=await mkdtemp(join(tmpdir(),"confirmation-"));t.after(()=>rm(dir,{recursive:true,force:true}));
  const projects=new InMemoryTableStore();
  await projects.saveTemplate("t",[{id:"design",name:"设计稿",ownerId:"member",plannedFinishAt:"2026-09-10",dependencyIds:[]}]);
  const project=await projects.createProjectFromTemplate({templateId:"t",projectName:"测试项目",chatId:"chat",ownerId:"pm"});
  project.external={bitableAppToken:"test_token",tableId:"t",rows:[{name:"设计稿",recordId:"r1"}]};await projects.updateProject(project);
  const path=join(dir,"confirmations.json"),storage=new FileConfirmationStore(path),calls: any[]=[];
  const center=new ConfirmationCenter({projects,storage,operators:new Set(["admin"]),members:async()=>[{id:"member",name:"张三"},{id:"second",name:"李四"}],backend:backend||{async apply(...args){calls.push(args);return {kind:"applied"};}}});
  const candidate={sourceMessageIds:[message.id],milestoneId:"design",reason:"延期尚未确定",proposed:{plannedFinishAt:"2026-09-12"}};
  await center.collect(project,[candidate],[message]);
  const item=(await center.list(scope))[0];
  return {center,storage,projects,project,calls,item,candidate,path};
}

test("confirmation normalization requires real same-group evidence and whitelists valid values",async t=>{
  const f=await fixture(t);
  assert.equal(validConfirmationDate("2026-02-30"),false);
  assert.equal(validConfirmationDate("2028-02-29"),true);
  const result=normalizeConfirmationCandidates([
    {...f.candidate,sourceMessageIds:["fake"]},
    {...f.candidate,sourceMessageIds:["foreign"]},
    {...f.candidate,proposed:{status:"已完成",ownerId:"outsider",startDate:"2026-02-30",plannedFinishAt:"2026-09-12"}}
  ],f.project,[message,{...message,id:"foreign",chatId:"other"}],new Set(["member"]));
  assert.equal(result.length,1);assert.deepEqual(result[0].proposed,{plannedFinishAt:"2026-09-12"});
});

test("conflicting dates and explicitly pending nodes never enter automatic writes",()=>{
  const base={sourceMessageId:"s1",milestoneId:"design",confidence:"high" as const,reason:"明确"};
  const result=partitionDailyConfirmations({summary:"",updates:[{...base,plannedFinishAt:"2026-09-10"},{...base,sourceMessageId:"s2",plannedFinishAt:"2026-09-12"},{...base,milestoneId:"launch"}],pendingConfirmations:[]});
  assert.deepEqual(result.automatic.map(x=>x.milestoneId),["launch"]);assert.equal(result.pending.length,2);
  assert.equal(partitionDailyConfirmations({summary:"",updates:[base],pendingConfirmations:[{sourceMessageIds:["s1"],milestoneId:"design",reason:"复核",proposed:{}}]}).automatic.length,0);
});

test("collection deduplicates and survives restart with original evidence",async t=>{
  const f=await fixture(t);assert.equal(await f.center.collect(f.project,[f.candidate],[message]),0);
  const state=await new FileConfirmationStore(f.path).snapshot();
  assert.equal(Object.keys(state.items).length,1);assert.equal(state.items[f.item.id].evidence[0].text,message.text);
  assert.equal(state.items[f.item.id].evidence[0].senderName,"张三");
});

test("group visibility, private ownership, operations and obsolete binding are enforced",async t=>{
  const f=await fixture(t);
  assert.equal((await f.center.list({...scope,actorId:"member"})).length,1);
  assert.equal((await f.center.list({...scope,chatId:"other"})).length,0);
  assert.equal((await f.center.list({...scope,actorId:"member",chatId:"dm",direct:true})).length,0);
  assert.equal((await f.center.list({...scope,chatId:"dm",direct:true})).length,1);
  await assert.rejects(f.center.decide(f.item.id,{...scope,actorId:"member"},"confirm",1),/只有项目负责人/);
  f.project.external!.bitableAppToken="replacement";await f.projects.updateProject(f.project);
  await assert.rejects(f.center.decide(f.item.id,scope,"confirm",1),/更换绑定/);assert.equal(f.calls.length,0);
});

test("editing validates names and dates, creates a new draft, and confirmation writes only its selected fields",async t=>{
  const f=await fixture(t);
  await assert.rejects(f.center.edit(f.item.id,scope,"负责人=张"),/姓名唯一/);
  await assert.rejects(f.center.edit(f.item.id,scope,"理论日期=2026-02-30"),/真实有效/);
  await assert.rejects(f.center.edit(f.item.id,scope,"状态=已完成"),/只能修改/);
  const edited=await f.center.edit(f.item.id,scope,"节点=设计稿 负责人=李四 开始日期=2026-09-07 理论日期=2026-09-13");
  assert.equal(edited.revision,2);assert.equal(f.calls.length,0);
  await assert.rejects(f.center.decide(edited.id,scope,"confirm",1),/版本/);
  await assert.rejects(f.center.decide(edited.id,scope,"confirm"),/版本/);
  const results=await Promise.all([f.center.decide(edited.id,scope,"confirm",2),f.center.decide(edited.id,scope,"confirm",2)]);
  assert.ok(results.every(x=>x.status==="confirmed"));assert.equal(f.calls.length,1);
  assert.deepEqual(f.calls[0][2],{ownerId:"second",startDate:"2026-09-07",plannedFinishAt:"2026-09-13"});
  const milestone=(await f.projects.getProject(f.project.id))!.milestones[0];
  assert.equal(milestone.status,"未开始");assert.equal(milestone.actualFinishAt,undefined);assert.equal(milestone.plannedFinishAt,"2026-09-13");
  assert.equal(results[0].decidedBy,"pm");
});

test("defer and restore preserve evidence without a remote write",async t=>{
  const f=await fixture(t);const deferred=await f.center.decide(f.item.id,scope,"defer",1);
  assert.equal((await f.center.list(scope)).length,0);assert.equal((await f.center.list(scope,true)).length,1);
  assert.equal((await new FileConfirmationStore(f.path).snapshot()).items[f.item.id].status,"deferred");
  await assert.rejects(f.center.decide(f.item.id,scope,"confirm",deferred.revision),/先恢复/);
  const restored=await f.center.decide(f.item.id,scope,"restore",deferred.revision);
  assert.equal(restored.status,"pending");assert.deepEqual(restored.evidence,f.item.evidence);assert.equal(f.calls.length,0);
});

test("live conflict refreshes the baseline and requires a second explicit confirmation",async t=>{
  let count=0;const f=await fixture(t,{async apply(_project,item){count++;return count===1?{kind:"conflict",current:{plannedFinishAt:"2026-09-11"}}:{kind:"applied"};}});
  const conflict=await f.center.decide(f.item.id,scope,"confirm",1);
  assert.equal(conflict.status,"pending");assert.equal(conflict.revision,2);assert.equal(conflict.baseline.plannedFinishAt,"2026-09-11");
  await assert.rejects(f.center.decide(f.item.id,scope,"confirm",1),/版本/);
  assert.equal((await f.center.decide(f.item.id,scope,"confirm",2)).status,"confirmed");
});

test("an ambiguous remote success freezes intent and retry reads it without another write",async t=>{
  let current="2026-09-10",writes=0;
  const f=await fixture(t,{async apply(_project,item,patch){
    const decision=compareConfirmation({plannedFinishAt:current},item.baseline,patch);
    if(decision==="write"){writes++;current=patch.plannedFinishAt!;throw new Error("timeout after success");}
    return {kind:"applied"};
  }});
  const first=await f.center.decide(f.item.id,scope,"confirm",1);assert.equal(first.status,"applying");assert.ok(first.lastError);
  await assert.rejects(f.center.edit(f.item.id,scope,"理论日期=2026-09-20"),/正在写入/);
  await assert.rejects(f.center.decide(f.item.id,scope,"defer",1),/核验/);
  assert.equal((await f.center.decide(f.item.id,scope,"confirm",1)).status,"confirmed");assert.equal(writes,1);
});

test("unassigned capture requires selecting a real node before any field write",async t=>{
  const f=await fixture(t);const captured=await f.center.capture(scope,{...message,id:"ambiguous",text:"那个时间还没定"});
  await assert.rejects(f.center.capture(scope,{...message,chatId:"foreign"}),/对应项目群/);
  const edited=await f.center.edit(captured.id,scope,"理论日期=2026-09-20");
  await assert.rejects(f.center.decide(edited.id,scope,"confirm",edited.revision),/指定项目中的节点/);
  assert.equal(f.calls.length,0);
});

test("Bitable confirmation updates one unique row and only whitelisted columns",async t=>{
  const f=await fixture(t);const writes:any[]=[];
  let rows:any[]=[{record_id:"r1",fields:{"节点名称":"设计稿","理论日期":Date.parse("2026-09-10T00:00:00+08:00"),"执行负责人":[{id:"member"}],"状态":"未开始"}},{record_id:"r2",fields:{"节点名称":"上市"}}];
  const backend=new ConfirmationBitable({pickTable:async()=>({table_id:"t"}),fields:async()=>["节点名称","理论日期","执行负责人","开始日期"],rows:async()=>rows,update:async request=>{writes.push(request);Object.assign(rows[0].fields,request.data.fields);return {code:0};}});
  assert.equal((await backend.apply(f.project,f.item,f.item.proposed)).kind,"applied");
  assert.equal(writes.length,1);assert.equal(writes[0].path.record_id,"r1");assert.deepEqual(Object.keys(writes[0].data.fields),["理论日期"]);
  assert.throws(()=>buildConfirmedFields({status:"已完成"} as any),/不允许/);
  rows.push({...rows[0],record_id:"duplicate"});await assert.rejects(backend.apply(f.project,f.item,f.item.proposed),/重名/);assert.equal(writes.length,1);
  assert.equal(snapshotConfirmedFields({"理论日期":Date.parse("2026-09-12T00:00:00+08:00")}).plannedFinishAt,"2026-09-12");
});

test("card callback rejects forwarded origins and non-owners, acknowledges before remote work and deduplicates",async t=>{
  let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});let writes=0;
  const f=await fixture(t,{async apply(){writes++;await gate;return {kind:"applied"};}});
  let cardIndex=0;const presenter={async sendGroupMessage(){},async sendCard(){return `card${++cardIndex}`;}};
  const controller=new ConfirmationController(f.center,presenter);await controller.show(f.item,scope);
  const event={operator:{open_id:"pm"},context:{open_chat_id:"chat",open_message_id:"card1"},action:{value:{confirmation_id:f.item.id,revision:1,action:"confirm"}}};
  assert.equal((await controller.handleCard({...event,context:{...event.context,open_message_id:"forwarded"}}) as any).toast.type,"error");
  assert.equal((await controller.handleCard({...event,operator:{open_id:"member"}}) as any).toast.type,"error");
  const acknowledged=await controller.handleCard(event);assert.equal((acknowledged as any).toast.type,"info");
  await controller.handleCard(event);assert.equal(Object.keys((await f.storage.snapshot()).requests).length,1);
  release();await controller.drain();
  // The scheduled worker may already own the drain; wait for completion without a fixed sleep.
  for(let i=0;i<100 && (await f.center.get(f.item.id,scope)).status!=="confirmed";i++) await new Promise(r=>setImmediate(r));
  assert.equal((await f.center.get(f.item.id,scope)).status,"confirmed");assert.equal(writes,1);
});

test("persisted card intents resume after restart and text commands remain usable",async t=>{
  const f=await fixture(t);await f.storage.change(s=>{s.requests.resume={command:{action:"confirm",id:f.item.id,revision:1},...scope,status:"running",createdAt:new Date().toISOString()};});
  const texts:string[]=[];const controller=new ConfirmationController(f.center,{async sendGroupMessage(_chat,text){texts.push(text);},async sendCard(){return "result";}});
  await controller.drain();assert.equal(f.calls.length,1);assert.equal((await f.storage.snapshot()).requests.resume.status,"done");
  assert.equal(await controller.handleText({...message,senderId:"pm",text:"/待确认"},false),true);
  assert.equal(await controller.handleText({...message,text:"普通群聊"},false),false);
  assert.ok(texts.some(x=>x.includes("待确认事项中心")));
  assert.equal(parseConfirmationCommand(`/待确认 确认 ${f.item.id} v2`)?.revision,2);
});

test("project mutation queue serializes concurrent writers and releases after errors",async()=>{
  const order:string[]=[];let release!:()=>void;const gate=new Promise<void>(r=>release=r);
  const first=withProjectMutation("test",async()=>{order.push("first");await gate;throw new Error("expected");});
  const caught=assert.rejects(first,/expected/);
  const second=withProjectMutation("test",async()=>{order.push("second");});
  await new Promise(r=>setImmediate(r));assert.deepEqual(order,["first"]);release();await Promise.all([caught,second]);assert.deepEqual(order,["first","second"]);
});

test("damaged storage fails closed and card source text cannot inject a mention",async t=>{
  const f=await fixture(t);await writeFile(f.path,JSON.stringify({version:1,items:"bad",cards:{},requests:{}}));
  await assert.rejects(f.storage.snapshot(),/损坏/);
  f.item.evidence[0].text='<at id="all">所有人</at>';
  assert.ok(!JSON.stringify(buildConfirmationCard(f.item,false)).includes('<at'));
});

test("daily summary persists ambiguous issues before marking success and holds the contested node",async t=>{
  const f=await fixture(t);const archive=new FileMessageArchive(f.path+".archive");
  await archive.append(message);const sent:string[]=[];let syncs=0,fail=true;
  const notifier={async sendGroupMessage(_chat:string,text:string){sent.push(text);}};
  const runner=new DailySummaryRunner({timeZone:"Asia/Shanghai",targetMinutes:0,retentionDays:30},{
    store:f.projects,archive,notifier,processor:new MessageProcessor(f.projects,notifier),listMembers:async()=>[],
    syncProject:async()=>{syncs++;},collectConfirmations:async(...args)=>{if(fail)throw new Error("queue disk unavailable");return f.center.collect(...args);},
    summarizer:{async summarize(){return {summary:"需要复核",updates:[{sourceMessageId:message.id,milestoneId:"design",confidence:"high" as const,plannedFinishAt:"2026-09-15",reason:"日期"}],pendingConfirmations:[f.candidate]};}}
  });
  const now=new Date("2026-09-06T12:00:00Z");assert.equal((await runner.runDue(() => now))[0].status,"failed");
  assert.equal(await archive.getDailySummaryRun("chat","2026-09-06"),undefined);assert.equal(syncs,0);assert.equal(sent.length,0);
  assert.equal((await runner.runDue(() => now))[0].status,"retry_waiting");
  fail=false;assert.equal((await runner.runDue(() => new Date(now.getTime()+11*60_000)))[0].status,"completed");assert.equal(syncs,0);
  assert.match(sent[0],/待确认事项中心/);assert.equal((await f.projects.getProject(f.project.id))!.milestones[0].plannedFinishAt,"2026-09-10");
});

test("frozen row mappings stop replacement rows; partial retries only write missing fields and re-read",async t=>{
  const f=await fixture(t);const writes:any[]=[];
  let id="rX";
  const backend=new ConfirmationBitable({
    pickTable:async()=>({table_id:"t"}),fields:async()=>["节点名称","理论日期","执行负责人","开始日期"],
    rows:async()=>[{record_id:id,fields:{"节点名称":"设计稿","理论日期":"2026-09-10","执行负责人":[{id:"newOwner"}]}}],
    update:async request=>{writes.push(request);return {code:0};}
  });
  const patch={...f.item.proposed,ownerId:"newOwner"};
  await assert.rejects(backend.apply(f.project,f.item,patch),/绑定已变化/);
  assert.equal(writes.length,0);
  id="r1";
  await assert.rejects(backend.apply(f.project,f.item,patch),/回读不一致/);
  assert.deepEqual(Object.keys(writes[0].data.fields),["理论日期"]);
  delete f.project.external!.rows;
  const legacy=await backend.apply(f.project,f.item,patch);
  assert.equal(legacy.kind,"conflict");
  assert.deepEqual(legacy.target,{tableId:"t",recordId:"r1"});
  assert.equal(writes.length,1);
});

test("visible pending and deferred slices only point at real next pages",async t=>{
  const f=await fixture(t);let text="",cards=0;
  const controller=new ConfirmationController(f.center,{
    async sendGroupMessage(_,content){text=content;},async sendCard(){return String(++cards);}
  });
  for (const deferred of [false,true]) for (const count of [0,1,3,4,6]) {
    await f.storage.change(state=>{
      state.items={};
      for(let i=0;i<count;i++){
        const id="Q"+String(i).padStart(12,"0");
        state.items[id]={...f.item,id,status:deferred?"deferred":"pending"};
      }
    });
    for(const page of [1,2,3]){
      const prefix=deferred?"/待确认 暂缓列表 ":"/待确认 ";
      cards=0;text="";
      await controller.handleText({...message,text:prefix+page},false);
      assert.equal(cards,Math.max(0,Math.min(3,count-(page-1)*3)));
      assert.equal(text.includes("更多"),count>3*page);
      if(count>3*page)assert.ok(text.includes(prefix+(page+1)));
      if(!count)assert.match(text,/暂无事项/);
      else if(count<=(page-1)*3)assert.match(text,/已到末页/);
    }
  }
});

test("manual capture and automatic collection both reject evidence before rebinding", async t => {
  const { project, projects, center, candidate } = await fixture(t);
  project.boundAt = "2026-09-06T04:00:00Z";
  await projects.updateProject(project);
  await assert.rejects(center.capture(scope, message), /绑定后/);
  assert.equal(await center.collect(project, [candidate], [message]), 0);
  assert.deepEqual(await center.list(scope), []);
  const current = await center.capture(scope, { ...message, id: "fresh", sentAt: project.boundAt });
  assert.deepEqual(current.sourceMessageIds, ["fresh"]);
});

test('meeting handoff proposes only verified fields, deduplicates and never writes on capture',async t=>{
  const f=await fixture(t);
  const source={...message,senderId:scope.actorId,id:'handoff1',text:'/会后收录 T0123456789｜测试项目｜设计稿打样｜李四｜2026-09-19'};
  await assert.rejects(f.center.fromMeeting({...scope,actorId:"other"},source));
  const a=await f.center.fromMeeting(scope,source);
  assert.deepEqual(a.proposed,{ownerId:'second',plannedFinishAt:'2026-09-19'});
  assert.equal((await f.center.fromMeeting(scope,{...source,id:'duplicate'})).id,a.id);
  assert.equal(a.milestoneId,'design');assert.equal(a.status,'pending');
  await assert.rejects(f.center.fromMeeting({...scope,direct:true},source));
  await assert.rejects(f.center.fromMeeting(scope,{...source,text:source.text.replace("测试项目","其他项目")}));
  await assert.rejects(f.center.fromMeeting(scope,{...source,text:source.text.replace("09-19","02-31")}));
  assert.equal(f.calls.length,0);
});
test('retrospective highlights owner switch and deadline slip without disclosing raw ids',async t=>{
  const {progressSnapshot,retrospective}=await import('../src/core/retrospective.ts');
  const f=await fixture(t),old=progressSnapshot(f.project);
  const m=f.project.milestones[0];m.plannedFinishAt='2026-09-12';m.ownerId='second';
  const text=retrospective(f.project,'2026-09-15',old,[{id:'member',name:'张三'},{id:'second',name:'李四'}]);
  assert.match(text,/张三 → 李四/);assert.match(text,/延期/);assert.match(text,/逾期 3 天/);
  assert.doesNotMatch(text,/second|member/);
});
