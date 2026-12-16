import test from "node:test";
import assert from "node:assert/strict";
import { applyBitableDeadlineSnapshot, assertDeadlineRefreshSucceeded, buildFieldsToWrite } from "../src/feishu/progressTableSync.ts";
import type { MilestoneRecord, ProjectRecord } from "../src/core/types.ts";

test("reminders fail closed when the live deadline table cannot be identified", () => {
  for (const skippedReason of ["project_has_no_bitable_app_token", "timeline_table_not_found", "name_or_planned_field_not_found"]) {
    assert.throws(() => assertDeadlineRefreshSucceeded({ skippedReason }), /跳过催办/);
  }
  assert.doesNotThrow(() => assertDeadlineRefreshSucceeded({}));
});

test("writes only owner, start date and theoretical date", () => {
  const milestone: MilestoneRecord = {
    id: "kickoff",
    name: "启动会",
    ownerId: "ou_verified",
    plannedFinishAt: "2026-08-01",
    dependencyIds: [],
    status: "已完成",
    actualStartAt: "2026-07-31T02:00:00.000Z",
    actualFinishAt: "2026-07-31T05:00:00.000Z",
    recentUpdatedAt: "2026-07-31T05:00:00.000Z",
    recentUpdateSource: "m_1: 启动会已经完成",
    reminderCount: 0
  };

  const fields = buildFieldsToWrite(milestone, {
    ownerField: "执行负责人",
    startField: "开始日期",
    plannedField: "理论日期"
  });

  assert.deepEqual(fields["执行负责人"], [{ id: "ou_verified" }]);
  assert.equal(fields["开始日期"], new Date(milestone.actualStartAt!).getTime());
  assert.equal(typeof fields["理论日期"], "number");
  assert.deepEqual(Object.keys(fields).sort(), ["开始日期", "执行负责人", "理论日期"].sort());
});

test("keeps untouched template business fields blank", () => {
  const milestone: MilestoneRecord = {
    id: "kickoff",
    name: "启动会",
    ownerId: "unknown_owner",
    plannedFinishAt: "2099-12-31",
    dependencyIds: [],
    status: "未开始",
    reminderCount: 2,
    lastReminderAt: "2026-07-31T05:00:00.000Z"
  };

  assert.deepEqual(buildFieldsToWrite(milestone, {
    ownerField: "执行负责人",
    startField: "开始日期",
    plannedField: "理论日期"
  }), {});
});

test("refreshes stale cached deadlines and clears reminder history from the live table", () => {
  const project: ProjectRecord = {
    id: "project_1",
    name: "项目",
    chatId: "chat_1",
    ownerId: "u_pm",
    createdAt: "2026-08-01T00:00:00.000Z",
    active: true,
    milestones: [
      { ...milestoneForRefresh("kickoff", "上新启动会", "2026-07-28"), reminderCount: 4, lastReminderAt: "2026-08-27T00:00:00.000Z" },
      { ...milestoneForRefresh("briefing", "项目宣讲会", "2026-08-21"), reminderCount: 4, lastReminderAt: "2026-08-27T00:00:00.000Z" }
    ]
  };

  const result = applyBitableDeadlineSnapshot(project, [
    { name: "上新启动会", plannedFinishAt: null },
    { name: "项目宣讲会", plannedFinishAt: "2026-09-10" }
  ]);

  assert.deepEqual(result, { updated: 2, cleared: 1 });
  assert.equal(project.milestones[0].plannedFinishAt, "2099-12-31");
  assert.equal(project.milestones[1].plannedFinishAt, "2026-09-10");
  assert.equal(project.milestones[0].reminderCount, 0);
  assert.equal(project.milestones[0].lastReminderAt, undefined);
});

function milestoneForRefresh(id: string, name: string, plannedFinishAt: string): MilestoneRecord {
  return {
    id,
    name,
    ownerId: "unknown_owner",
    plannedFinishAt,
    dependencyIds: [],
    status: "未开始",
    reminderCount: 0
  };
}

test("live completion, reassignment, cleared dates and duplicate rows guard actual reminder dispatch",async()=>{
  const {InMemoryTableStore}=await import("../src/adapters/inMemoryTableStore.ts");
  const {ReminderScanner}=await import("../src/core/reminderScanner.ts");
  const {applyLiveReminderRows}=await import("../src/feishu/progressTableSync.ts");
  const store=new InMemoryTableStore();
  const names=["已交付","未排期","已改派","同名","无法识别人","状态完成"];
  await store.saveTemplate("t",names.map(name=>({id:name,name,ownerId:"ou_Old",dependencyIds:[],plannedFinishAt:"2026-01-01"})));
  const project=await store.createProjectFromTemplate({templateId:"t",chatId:"group",ownerId:"pm",projectName:"project"});
  project.milestones[1].status="进行中";project.milestones[1].dependencyIds=["已改派"];
  const records=[...names,"同名"].map((name,i)=>({record_id:String(i),fields:{
    节点名称:name,理论日期:i===1?null:"2026-01-01",执行负责人:i===4?[]:[{id:"ou_New"}],
    实际完成日期:i===0?"2026-01-01":null,状态:i===5?"已完成":"进行中"
  }}));
  const fields=Object.keys(records[0].fields);
  const result=applyLiveReminderRows(project,fields,records);
  assert.equal(result.skipped,3);
  assert.equal(project.milestones[0].ownerId,"ou_New");
  await store.updateProject(project);
  const sends:string[][]=[];
  const scanner=new ReminderScanner(store,{async sendGroupMessage(_,text,mentions){assert.doesNotMatch(text,/2099/);sends.push(mentions!);}});
  const clock=()=>new Date("2026-01-02T09:00:00Z");
  assert.deepEqual((await scanner.scan({},clock)).map(e=>e.milestoneId),["已改派"]);
  assert.deepEqual(sends,[["ou_New"]]);
  assert.deepEqual(await scanner.scan({},clock),[]);
  assert.ok(applyLiveReminderRows(project,fields.filter(f=>f!=="实际完成日期"),records).skippedReason);
});

test("manual receipt identifies skipped rows even when other reminders were sent", async () => {
  const {formatManualReminderResult}=await import("../src/core/reminderScanner.ts");
  const {InMemoryTableStore}=await import("../src/adapters/inMemoryTableStore.ts");
  const store=new InMemoryTableStore();
  await store.saveTemplate("t",[{id:"n",name:"设计稿",ownerId:"ou_a",plannedFinishAt:"2026-09-10",dependencyIds:[]}]);
  const project=await store.createProjectFromTemplate({templateId:"t",chatId:"group",ownerId:"pm",projectName:"project"});
  project.milestones[0].reminderSkipReason="节点缺失、重名或绑定已变化";
  const receipt=formatManualReminderResult(project,1);
  assert.match(receipt,/发送 1 条催办/);
  assert.match(receipt,/重名或绑定已变化/);
  assert.throws(()=>assertDeadlineRefreshSucceeded({skippedReason:"name_deadline_owner_or_completion_not_unique"}),/实际完成日期/);
});
