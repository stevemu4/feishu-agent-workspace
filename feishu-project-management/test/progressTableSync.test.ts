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
