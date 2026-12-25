import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {FileMessageArchive} from "../src/adapters/fileMessageArchive.ts";
import {InMemoryTableStore} from "../src/adapters/inMemoryTableStore.ts";
import {DailySummaryRunner} from "../src/feishu/dailySummaryRunner.ts";

for(const total of [299,300,301])test("exact coverage across a tied timestamp and restart: "+total,async t=>{
  const dir=await mkdtemp(join(tmpdir(),"coverage-"));t.after(()=>rm(dir,{recursive:true,force:true}));
  const archive=new FileMessageArchive(join(dir,"archive.json"));
  const store=new InMemoryTableStore();
  await store.saveTemplate("t",[]);
  await store.createProjectFromTemplate({templateId:"t",projectName:"project",chatId:"group",ownerId:"pm"});
  const ids=Array.from({length:total},(_,i)=>"msg"+i);
  for(const id of ids)await archive.append({id,senderId:"pm",chatId:"group",text:id,sentAt:"2026-07-07T04:30:00Z"});
  const seen:string[]=[],sent:string[]=[];
  let fail=false;
  const make=()=>new DailySummaryRunner({timeZone:"Asia/Shanghai",targetMinutes:0,retentionDays:1},{
    store,archive,listMembers:async()=>[],notifier:{sendGroupMessage:async(_,text)=>{sent.push(text);}},
    summarizer:{maxMessages:300,async summarize({messages}){
      if(fail)throw new Error("model unavailable");
      assert.ok(messages.length<=300);
      seen.push(...messages.map(x=>x.id));
      return {summary:"summary",updates:[]};
    }}
  });
  const result=await make().runDue(()=>new Date("2026-07-07T10:30:00Z"));
  assert.equal(result[0].status,"completed");
  const latest=await archive.getLatestDailySummaryRun("group");
  assert.deepEqual(latest?.analyzedIds,ids.slice(0,300));
  assert.deepEqual(latest?.pendingIds,ids.slice(300));
  assert.equal(latest?.messageCount,Math.min(300,total));
  if(total>300){
    assert.match(sent[0],/已分析 300\/301/);
    await archive.pruneMessagesBefore("2026-07-08T10:30:00Z");
    fail=true;
    const tomorrow=()=>new Date("2026-07-08T10:30:00Z");
    assert.equal((await make().runDue(tomorrow))[0].status,"failed");
    assert.deepEqual(await archive.getLatestDailySummaryRun("group"),latest);
    fail=false;
    assert.equal((await make().runDue(tomorrow))[0].status,"completed");
    assert.equal(sent.length,2);
  }
  assert.deepEqual(seen,ids);
});

test("50 groups share four slots across overlapping scheduler ticks",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"concurrency-"));t.after(()=>rm(dir,{recursive:true,force:true}));
  const archive=new FileMessageArchive(join(dir,"archive.json"));
  const store=new InMemoryTableStore();
  await store.saveTemplate("t",[]);
  for(let i=0;i<50;i++){
    const chatId="group"+i;
    await store.createProjectFromTemplate({templateId:"t",projectName:chatId,chatId,ownerId:"pm"});
    await archive.append({id:"m"+i,chatId,senderId:"pm",text:chatId,sentAt:"2026-12-15T04:30:00Z"});
  }
  const sent=new Set<string>();
  let active=0,peak=0;
  const runner=new DailySummaryRunner({timeZone:"Asia/Shanghai",targetMinutes:0,retentionDays:1,maxConcurrent:4},{
    store,archive,listMembers:async()=>[],notifier:{sendGroupMessage:async(chat,text)=>{
      assert.ok(text.includes("summary-"+chat));assert.ok(!sent.has(chat));sent.add(chat);
    }},
    summarizer:{async summarize({messages}){
      active++;
      peak=Math.max(peak,active);
      await new Promise(resolve=>setTimeout(resolve,200));
      active--;
      return {summary:"summary-"+messages[0].text,updates:[]};
    }}
  });
  const start = Date.now();
  const clock=()=>new Date(Date.parse("2026-12-15T10:35:00Z") + Date.now() - start);
  const results=await Promise.all([runner.runDue(clock),runner.runDue(clock)]);
  assert.equal(results.flat().filter(r=>r.status==="completed").length,50);
  assert.equal(sent.size,50);
  assert.ok(peak<=4 && peak>=2);
});

test("failed inference frees its slot and a queued project cannot start outside the delivery window", async t => {
  const dir = await mkdtemp(join(tmpdir(), "expiry-"));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const archive = new FileMessageArchive(join(dir,"archive.json"));
  const store = new InMemoryTableStore();
  await store.saveTemplate("t", []);
  for (const chatId of ["failed","stalled","queued"]) {
    await store.createProjectFromTemplate({templateId:"t",projectName:chatId,chatId,ownerId:"pm"});
    await archive.append({id:chatId,chatId,senderId:"pm",text:chatId,sentAt:"2026-12-15T04:30:00Z"});
  }
  let now = Date.parse("2026-12-15T10:35:00Z");
  const calls:string[] = [];
  const runner = new DailySummaryRunner({timeZone:"Asia/Shanghai",targetMinutes:0,retentionDays:1,maxConcurrent:1}, {
    store,archive,listMembers:async()=>[],notifier:{sendGroupMessage:async()=>assert.fail("no late delivery")},
    summarizer:{async summarize({project}){
      calls.push(project.chatId);
      if (project.chatId==="failed") throw new Error("model timeout");
      now += 50*60*1000;
      return { summary:"late",updates:[] };
    }}
  });
  const result = await runner.runDue(()=>new Date(now));
  assert.deepEqual(calls, ["failed","stalled"]);
  assert.deepEqual(result.map(r=>r.status), ["failed","expired","expired"]);
});

test("late arrivals cross the summary boundary exactly once even after a silent day",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"late-"));t.after(()=>rm(dir,{recursive:true,force:true}));
  const archive=new FileMessageArchive(join(dir,"archive.json")),store=new InMemoryTableStore();
  await store.saveTemplate("t",[]);await store.createProjectFromTemplate({templateId:"t",projectName:"project",chatId:"group",ownerId:"pm"});
  const seen:string[]=[];
  const run=(day:string)=>new DailySummaryRunner({timeZone:"Asia/Shanghai",targetMinutes:0,retentionDays:7},{
    store,archive,listMembers:async()=>[],notifier:{sendGroupMessage:async()=>{}},
    summarizer:{async summarize({messages}){seen.push(...messages.map(x=>x.id));return {summary:"ok",updates:[]}}}
  }).runDue(()=>new Date(day+"T10:30:00Z"));
  const add=(id:string)=>archive.append({id,senderId:"pm",chatId:"group",text:id,sentAt:"2026-12-21T10:29:59Z"});
  await add("first");await run("2026-12-21");await add("late");await add("/会后收录 T0123456789｜项目｜行动｜张三｜待确认");await run("2026-12-22");await run("2026-12-23");
  assert.deepEqual(seen,["first","late"]);
});
