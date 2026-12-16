import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileTableStore } from "../src/adapters/fileTableStore.ts";
import { InMemoryTableStore } from "../src/adapters/inMemoryTableStore.ts";
import { normalizeMentionedDate } from "../src/core/dates.ts";
import { MessageProcessor } from "../src/core/messageProcessor.ts";
import type { ChatMessage, TemplateMilestone } from "../src/core/types.ts";

const template: TemplateMilestone[] = [
  {
    id: "kickoff",
    name: "启动会",
    ownerId: "unknown_owner",
    plannedFinishAt: "2099-12-31",
    dependencyIds: []
  }
];

test("does not treat a completion question as completed", async () => {
  const { store, project, processor } = await setup();
  const result = await processor.process(message("启动会完成了吗？"));

  assert.equal(result.handled, false);
  const updated = await store.getProject(project.id);
  assert.equal(updated?.milestones[0].status, "未开始");
});

test("does not treat a negated completion as completed", async () => {
  const { store, project, processor } = await setup();
  await processor.process(message("启动会还没完成"));

  const updated = await store.getProject(project.id);
  assert.notEqual(updated?.milestones[0].status, "已完成");
});

test("assigns a milestone owner from verified chat candidates", async () => {
  const { store, project, processor } = await setup();
  const result = await processor.process({
    ...message("启动会负责人是牟伟"),
    candidateUsers: [{ id: "ou_verified", name: "牟伟" }]
  });

  assert.equal(result.handled, true);
  const updated = await store.getProject(project.id);
  assert.equal(updated?.milestones[0].ownerId, "ou_verified");
});

test("records actual start, finish and last-update evidence", async () => {
  const { store, project, processor } = await setup();
  await processor.process(message("启动会正在进行中", "m_start", "2026-07-31T02:00:00.000Z"));
  await processor.process(message("启动会已经完成", "m_finish", "2026-07-31T05:00:00.000Z"));

  const updated = await store.getProject(project.id);
  assert.equal(updated?.milestones[0].actualStartAt, "2026-07-31T02:00:00.000Z");
  assert.equal(updated?.milestones[0].actualFinishAt, "2026-07-31T05:00:00.000Z");
  assert.equal(updated?.milestones[0].recentUpdatedAt, "2026-07-31T05:00:00.000Z");
});

test("normalizes year rollover and rejects impossible dates", () => {
  assert.equal(
    normalizeMentionedDate("1月2日完成", new Date("2026-12-31T10:00:00+08:00")),
    "2027-01-02"
  );
  assert.equal(
    normalizeMentionedDate("2月30日完成", new Date("2026-02-01T10:00:00+08:00")),
    undefined
  );
});

test("serializes concurrent file-store writes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "project-progress-store-"));
  try {
    const store = new FileTableStore(join(directory, "store.json"));
    await store.saveTemplate("template", template);
    await Promise.all([
      store.createProjectFromTemplate({
        templateId: "template",
        projectName: "项目A",
        chatId: "chat_a",
        ownerId: "ou_a"
      }),
      store.createProjectFromTemplate({
        templateId: "template",
        projectName: "项目B",
        chatId: "chat_b",
        ownerId: "ou_b"
      })
    ]);

    assert.equal((await store.listActiveProjects()).length, 2);
    assert.equal((await store.getProjectByChatId("chat_a"))?.name, "项目A");
    assert.equal((await store.getProjectByChatId("chat_b"))?.name, "项目B");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("keeps exactly one current project per group", async () => {
  const store = new InMemoryTableStore();
  await store.saveTemplate("template", template);
  const oldProject = await store.createProjectFromTemplate({
    templateId: "template",
    projectName: "旧项目",
    chatId: "chat_same",
    ownerId: "ou_old"
  });
  const newProject = await store.createProjectFromTemplate({
    templateId: "template",
    projectName: "新项目",
    chatId: "chat_same",
    ownerId: "ou_new"
  });

  assert.equal((await store.getProject(oldProject.id))?.active, false);
  assert.equal((await store.getProjectByChatId("chat_same"))?.id, newProject.id);
  assert.deepEqual((await store.listActiveProjects()).map((project) => project.id), [newProject.id]);
});

test("an archived project update cannot steal the current group mapping", async () => {
  const store = new InMemoryTableStore();
  await store.saveTemplate("template", template);
  const oldProject = await store.createProjectFromTemplate({
    templateId: "template",
    projectName: "旧项目",
    chatId: "chat_same",
    ownerId: "ou_old"
  });
  const newProject = await store.createProjectFromTemplate({
    templateId: "template",
    projectName: "新项目",
    chatId: "chat_same",
    ownerId: "ou_new"
  });
  oldProject.active = false;
  oldProject.name = "旧项目归档备注更新";
  await store.updateProject(oldProject);

  assert.equal((await store.getProjectByChatId("chat_same"))?.id, newProject.id);
});

async function setup() {
  const store = new InMemoryTableStore();
  await store.saveTemplate("template", template);
  const project = await store.createProjectFromTemplate({
    templateId: "template",
    projectName: "测试项目",
    chatId: "chat_test",
    ownerId: "ou_pm"
  });
  return { store, project, processor: new MessageProcessor(store) };
}

function message(text: string, id = "m_1", sentAt = "2026-07-31T01:00:00.000Z"): ChatMessage {
  return {
    id,
    chatId: "chat_test",
    senderId: "ou_sender",
    text,
    sentAt
  };
}

test("date evidence cannot assign the messenger; duplicate names are ambiguous",async()=>{
  const {store,project,processor}=await setup();
  const result=await processor.applyExtraction(message("启动会改到8月5日"),{
    relevant:true,milestoneId:"kickoff",plannedFinishAt:"2026-08-05",confidence:"high",reason:"只有日期"
  });
  assert.equal(result.handled,true);
  assert.equal((await store.getProject(project.id))!.milestones[0].ownerId,"unknown_owner");
  await processor.process({...message("启动会交给王宁","m2"),candidateUsers:[{name:"王宁",id:"a"},{name:"王宁",id:"b"}]});
  assert.equal((await store.getProject(project.id))!.milestones[0].ownerId,"unknown_owner");
  const explicit=message("启动会我来负责","m3");
  await processor.process(explicit);
  assert.equal((await store.getProject(project.id))!.milestones[0].ownerId,explicit.senderId);
});

test("a stale active snapshot cannot reopen a replaced file-backed project", async t => {
  const directory = await mkdtemp(join(tmpdir(), "project-rebind-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new FileTableStore(join(directory, "store.json"));
  await store.saveTemplate("template", template);
  const input = { templateId: "template", projectName: "旧项目", chatId: "chat", ownerId: "pm" };
  const old = await store.createProjectFromTemplate(input);
  const current = await store.createProjectFromTemplate({ ...input, projectName: "新项目" });
  await assert.rejects(store.updateProject(old), /绑定已变化/);
  assert.equal((await store.getProjectByChatId("chat"))?.id, current.id);
  assert.equal((await store.getProject(old.id))?.active, false);
});

test("an extractor completing after replacement cannot update a like-named milestone", async () => {
  const { store } = await setup();
  const processor = new MessageProcessor(store, undefined, async project => {
    await store.createProjectFromTemplate({
      templateId: "template", projectName: "新项目", chatId: project.chatId, ownerId: "pm"
    });
    return { relevant: true, milestoneId: "kickoff", status: "已完成", reason: "完成", confidence: "high" };
  });
  const result = await processor.process(message("启动会已完成"));
  assert.equal(result.handled, false);
  assert.equal((await store.getProjectByChatId("chat_test"))?.milestones[0].status, "未开始");
});
