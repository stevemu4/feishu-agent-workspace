import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryTableStore } from "../src/adapters/inMemoryTableStore.ts";
import { MessageProcessor } from "../src/core/messageProcessor.ts";
import type { ChatMessage } from "../src/core/types.ts";

test("extracts milestone status and normalizes relative date", async () => {
  const store = new InMemoryTableStore();
  await store.saveTemplate("template", [
    {
      id: "proposal",
      name: "方案定稿",
      ownerId: "u_li",
      plannedFinishAt: "2026-07-20",
      dependencyIds: []
    }
  ]);
  const project = await store.createProjectFromTemplate({
    templateId: "template",
    projectName: "测试项目",
    chatId: "chat_test",
    ownerId: "u_pm"
  });
  const processor = new MessageProcessor(store);

  const result = await processor.process(message("方案定稿这周五能弄完"));

  assert.equal(result.handled, true);
  const updated = await store.getProject(project.id);
  assert.equal(updated?.milestones[0].status, "进行中");
  assert.equal(updated?.milestones[0].plannedFinishAt, "2026-07-10");
  assert.match(updated?.milestones[0].recentUpdateSource ?? "", /方案定稿/);
});

test("ignores unrelated chat messages", async () => {
  const store = new InMemoryTableStore();
  await store.saveTemplate("template", [
    {
      id: "kickoff",
      name: "启动会",
      ownerId: "u_zhang",
      plannedFinishAt: "2026-07-08",
      dependencyIds: []
    }
  ]);
  await store.createProjectFromTemplate({
    templateId: "template",
    projectName: "测试项目",
    chatId: "chat_test",
    ownerId: "u_pm"
  });
  const processor = new MessageProcessor(store);

  const result = await processor.process(message("今天午饭吃什么？"));

  assert.equal(result.handled, false);
});

test("does not infer owner milestone from casual date-only chatter", async () => {
  const store = new InMemoryTableStore();
  await store.saveTemplate("template", [
    {
      id: "briefing",
      name: "宣讲会",
      ownerId: "u_wang",
      plannedFinishAt: "2026-07-13",
      dependencyIds: []
    }
  ]);
  await store.createProjectFromTemplate({
    templateId: "template",
    projectName: "测试项目",
    chatId: "chat_test",
    ownerId: "u_pm"
  });
  const processor = new MessageProcessor(store);

  const result = await processor.process({
    ...message("今天天气不错，大家辛苦"),
    senderId: "u_wang"
  });

  assert.equal(result.handled, false);
});

test("uses reply context to find the milestone", async () => {
  const store = new InMemoryTableStore();
  await store.saveTemplate("template", [
    {
      id: "kickoff",
      name: "启动会",
      ownerId: "u_zhang",
      plannedFinishAt: "2026-07-08",
      dependencyIds: []
    }
  ]);
  const project = await store.createProjectFromTemplate({
    templateId: "template",
    projectName: "测试项目",
    chatId: "chat_test",
    ownerId: "u_pm"
  });
  const processor = new MessageProcessor(store);
  const replyTo = message("启动会今天能结束", "m_parent");

  const result = await processor.process(message("做完了", "m_child"), { replyTo });

  assert.equal(result.handled, true);
  const updated = await store.getProject(project.id);
  assert.equal(updated?.milestones[0].status, "已完成");
});

test("does not let an older daily-summary message overwrite newer progress", async () => {
  const store = new InMemoryTableStore();
  await store.saveTemplate("template", [{
    id: "kickoff",
    name: "启动会",
    ownerId: "u_zhang",
    plannedFinishAt: "2026-07-08",
    dependencyIds: []
  }]);
  const project = await store.createProjectFromTemplate({
    templateId: "template",
    projectName: "测试项目",
    chatId: "chat_test",
    ownerId: "u_pm"
  });
  project.milestones[0].status = "已完成";
  project.milestones[0].recentUpdatedAt = "2026-07-07T10:00:00.000Z";
  project.milestones[0].recentUpdateSource = "m_new: 启动会已经完成";
  await store.updateProject(project);

  const processor = new MessageProcessor(store);
  const result = await processor.applyExtraction(
    { ...message("启动会还在进行", "m_old"), sentAt: "2026-07-07T09:00:00.000Z" },
    {
      relevant: true,
      milestoneId: "kickoff",
      status: "进行中",
      confidence: "high",
      reason: "日终复核"
    },
    { notifyStatusChange: false }
  );

  assert.equal(result.handled, false);
  assert.equal(result.reason, "stale_message");
  assert.equal((await store.getProject(project.id))?.milestones[0].status, "已完成");
});

function message(text: string, id = "m_1"): ChatMessage {
  return {
    id,
    chatId: "chat_test",
    senderId: "u_li",
    text,
    sentAt: "2026-07-07T03:00:00.000Z"
  };
}
