import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryTableStore } from "../src/adapters/inMemoryTableStore.ts";
import type { GroupNotifier, ProjectRecord, ReminderPolicy, TemplateMilestone } from "../src/core/types.ts";
import { ReminderScanner } from "../src/core/reminderScanner.ts";

class CapturingNotifier implements GroupNotifier {
  sent: Array<{ chatId: string; text: string; mentionUserIds: string[] }> = [];

  async sendGroupMessage(chatId: string, text: string, mentionUserIds: string[] = []) {
    this.sent.push({ chatId, text, mentionUserIds });
  }
}

const policy: ReminderPolicy = {
  dueSoonDays: 2,
  escalationThreshold: 3,
  minReminderIntervalHours: 12
};

test("reminds due-soon unfinished milestones", async () => {
  const { store, project } = await setupProject([
    milestone("kickoff", "启动会", "u_zhang", "2026-07-08")
  ]);
  const notifier = new CapturingNotifier();
  const events = await new ReminderScanner(store, notifier, policy).scan({}, () => new Date("2026-07-07T01:00:00.000Z"));

  assert.equal(events.length, 1);
  assert.equal(events[0].reason, "due_soon");
  assert.match(events[0].message, /即将到期/);
  assert.doesNotMatch(events[0].message, /u_zhang/);
  assert.deepEqual(notifier.sent[0].mentionUserIds, ["u_zhang"]);

  const updated = await store.getProject(project.id);
  assert.equal(updated?.milestones[0].reminderCount, 1);
});

test("does not remind a milestone whose live theoretical date is blank", async () => {
  const { store } = await setupProject([
    milestone("kickoff", "启动会", "u_zhang", "2099-12-31")
  ]);
  const notifier = new CapturingNotifier();
  const events = await new ReminderScanner(store, notifier, policy).scan({}, () => new Date("2026-08-27T01:00:00.000Z"));

  assert.equal(events.length, 0);
  assert.equal(notifier.sent.length, 0);
});

test("reminds overdue milestones before due-soon checks", async () => {
  const { store } = await setupProject([
    milestone("kickoff", "启动会", "u_zhang", "2026-07-06")
  ]);
  const notifier = new CapturingNotifier();
  const events = await new ReminderScanner(store, notifier, policy).scan({}, () => new Date("2026-07-07T01:00:00.000Z"));

  assert.equal(events.length, 1);
  assert.equal(events[0].reason, "overdue");
  assert.match(events[0].message, /已逾期/);
});

test("marks blocked when dependencies are unfinished", async () => {
  const { store, project } = await setupProject([
    milestone("kickoff", "启动会", "u_zhang", "2026-07-10"),
    milestone("proposal", "方案定稿", "u_li", "2026-07-08", ["kickoff"])
  ]);
  const notifier = new CapturingNotifier();
  const events = await new ReminderScanner(store, notifier, policy).scan({}, () => new Date("2026-07-07T01:00:00.000Z"));

  assert.equal(events.some((event) => event.reason === "blocked"), true);
  const updated = await store.getProject(project.id);
  assert.equal(updated?.milestones.find((item) => item.id === "proposal")?.status, "已阻塞");
});

test("does not mark a far-future unstarted dependency as blocked", async () => {
  const { store } = await setupProject([
    milestone("kickoff", "启动会", "u_zhang", "2026-07-20"),
    milestone("proposal", "方案定稿", "u_li", "2026-08-10", ["kickoff"])
  ]);
  const notifier = new CapturingNotifier();
  const events = await new ReminderScanner(store, notifier, policy).scan({}, () => new Date("2026-07-07T01:00:00.000Z"));

  assert.equal(events.some((event) => event.milestoneId === "proposal"), false);
});

test("restores a scanner-blocked milestone after dependencies complete", async () => {
  const { store, project } = await setupProject([
    milestone("kickoff", "启动会", "u_zhang", "2026-07-01"),
    milestone("proposal", "方案定稿", "u_li", "2026-08-10", ["kickoff"])
  ]);
  project.milestones[0].status = "已完成";
  project.milestones[1].status = "已阻塞";
  project.milestones[1].statusBeforeBlocked = "进行中";
  await store.updateProject(project);

  const notifier = new CapturingNotifier();
  await new ReminderScanner(store, notifier, policy).scan({}, () => new Date("2026-07-07T01:00:00.000Z"));

  const updated = await store.getProject(project.id);
  assert.equal(updated?.milestones[1].status, "进行中");
  assert.equal(updated?.milestones[1].statusBeforeBlocked, undefined);
});

test("does not remind again inside minimum interval", async () => {
  const { store } = await setupProject([
    {
      ...milestone("kickoff", "启动会", "u_zhang", "2026-07-08"),
      reminderCount: 1,
      lastReminderAt: "2026-07-07T00:00:00.000Z"
    }
  ]);
  const notifier = new CapturingNotifier();
  const events = await new ReminderScanner(store, notifier, policy).scan({}, () => new Date("2026-07-07T06:00:00.000Z"));

  assert.equal(events.length, 0);
  assert.equal(notifier.sent.length, 0);
});

test("does not use last updated time as a reminder deadline", async () => {
  const { store } = await setupProject([
    {
      ...milestone("kickoff", "启动会", "u_zhang", "2026-07-20"),
      reminderCount: 3,
      lastReminderAt: "2026-07-04T00:00:00.000Z",
      recentUpdatedAt: "2026-07-03T00:00:00.000Z"
    }
  ]);
  const notifier = new CapturingNotifier();
  const events = await new ReminderScanner(store, notifier, policy).scan({}, () => new Date("2026-07-07T01:00:00.000Z"));

  assert.equal(events.length, 0);
  assert.equal(notifier.sent.length, 0);
});

test("does not remind when the actual completion date is present", async () => {
  const { store, project } = await setupProject([
    milestone("kickoff", "启动会", "u_zhang", "2026-07-06")
  ]);
  project.milestones[0].actualFinishAt = "2026-07-06T10:00:00.000Z";
  await store.updateProject(project);
  const notifier = new CapturingNotifier();
  const events = await new ReminderScanner(store, notifier, policy).scan({}, () => new Date("2026-07-07T01:00:00.000Z"));

  assert.equal(events.length, 0);
  assert.equal(notifier.sent.length, 0);
});

test("treats an actual completion date as a completed dependency", async () => {
  const { store, project } = await setupProject([
    milestone("kickoff", "启动会", "u_zhang", "2026-07-01"),
    milestone("proposal", "方案定稿", "u_li", "2026-08-10", ["kickoff"])
  ]);
  project.milestones[0].actualFinishAt = "2026-07-01T10:00:00.000Z";
  project.milestones[1].status = "已阻塞";
  project.milestones[1].statusBeforeBlocked = "进行中";
  await store.updateProject(project);
  const notifier = new CapturingNotifier();
  const events = await new ReminderScanner(store, notifier, policy).scan({}, () => new Date("2026-07-07T01:00:00.000Z"));

  const updated = await store.getProject(project.id);
  assert.equal(events.some((event) => event.milestoneId === "proposal"), false);
  assert.equal(updated?.milestones[1].status, "进行中");
});

test("escalates repeated overdue reminders based on the theoretical date", async () => {
  const { store } = await setupProject([
    {
      ...milestone("kickoff", "启动会", "u_zhang", "2026-07-06"),
      reminderCount: 3,
      lastReminderAt: "2026-07-04T00:00:00.000Z",
      recentUpdatedAt: "2026-07-07T00:30:00.000Z"
    }
  ]);
  const notifier = new CapturingNotifier();
  const events = await new ReminderScanner(store, notifier, policy).scan({}, () => new Date("2026-07-07T01:00:00.000Z"));

  assert.equal(events.length, 1);
  assert.equal(events[0].reason, "overdue");
  assert.equal(events[0].escalatedTo, "u_pm");
  assert.deepEqual(notifier.sent[0].mentionUserIds, ["u_zhang", "u_pm"]);
});

test("manual scoped scan only reminds the requested chat", async () => {
  const store = new InMemoryTableStore();
  await store.saveTemplate("template", [milestone("kickoff", "启动会", "u_owner", "2026-07-06")]);
  await store.createProjectFromTemplate({
    templateId: "template",
    projectName: "项目 A",
    chatId: "chat_a",
    ownerId: "u_pm_a"
  });
  await store.createProjectFromTemplate({
    templateId: "template",
    projectName: "项目 B",
    chatId: "chat_b",
    ownerId: "u_pm_b"
  });
  const notifier = new CapturingNotifier();

  const events = await new ReminderScanner(store, notifier, policy).scan(
    { chatId: "chat_a" },
    () => new Date("2026-07-07T01:00:00.000Z")
  );

  assert.equal(events.length, 1);
  assert.equal(events[0].chatId, "chat_a");
  assert.deepEqual(notifier.sent.map((item) => item.chatId), ["chat_a"]);
});

async function setupProject(milestones: TemplateMilestone[]) {
  const store = new InMemoryTableStore();
  await store.saveTemplate("template", milestones);
  const project = await store.createProjectFromTemplate({
    templateId: "template",
    projectName: "测试项目",
    chatId: "chat_test",
    ownerId: "u_pm"
  });
  const patchedProject: ProjectRecord = {
    ...project,
    milestones: milestones.map((item) => ({
      ...item,
      status: "未开始",
      recentUpdateSource: undefined,
      recentUpdatedAt: "2026-07-01T00:00:00.000Z",
      reminderCount: "reminderCount" in item ? Number(item.reminderCount) : 0,
      lastReminderAt: "lastReminderAt" in item ? String(item.lastReminderAt) : undefined
    }))
  };
  await store.updateProject(patchedProject);
  return { store, project: patchedProject };
}

function milestone(
  id: string,
  name: string,
  ownerId: string,
  plannedFinishAt: string,
  dependencyIds: string[] = []
): TemplateMilestone {
  return { id, name, ownerId, plannedFinishAt, dependencyIds };
}
