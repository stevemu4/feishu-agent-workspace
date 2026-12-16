import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { FileMessageArchive } from "../src/adapters/fileMessageArchive.ts";
import { InMemoryTableStore } from "../src/adapters/inMemoryTableStore.ts";
import {
  isDailySummaryDue,
  localDateKey,
  normalizeDailySummaryResult,
  parseDailySummaryTime
} from "../src/core/dailySummary.ts";
import { MessageProcessor } from "../src/core/messageProcessor.ts";
import type { ChatMessage, GroupNotifier } from "../src/core/types.ts";
import { DailySummaryRunner, normalizeDailySummaryForCard } from "../src/feishu/dailySummaryRunner.ts";

test("normalizes model Markdown for Feishu daily-report cards", () => {
  const result = normalizeDailySummaryForCard(
    "## 2026-09-17 抹茶（魔兽）项目日报\n\n### 今日进展\n- 物料已下单\n\n---\n\n### 下一步\n- 确认排期"
  );

  assert.equal(result, "**今日进展**\n- 物料已下单\n\n**下一步**\n- 确认排期");
  assert.doesNotMatch(result, /^#{1,6}\s/m);
  assert.doesNotMatch(result, /^---+$/m);
});

test("archives messages once and filters them by project local date", async () => {
  const directory = await mkdtemp(join(tmpdir(), "project-daily-"));
  try {
    const archive = new FileMessageArchive(join(directory, "archive.json"));
    const first = message("m1", "2026-07-07T15:59:00.000Z", "启动会开始了");
    const second = message("m2", "2026-07-07T16:01:00.000Z", "第二天消息");
    await archive.append(first);
    await archive.append(first);
    await archive.append(second);

    assert.deepEqual(
      (await archive.listByLocalDate("chat_test", "2026-07-07", "Asia/Shanghai")).map((item) => item.id),
      ["m1"]
    );
    assert.deepEqual(
      (await archive.listByLocalDate("chat_test", "2026-07-08", "Asia/Shanghai")).map((item) => item.id),
      ["m2"]
    );
    assert.deepEqual(
      (await archive.listAfter("chat_test", first.sentAt, second.sentAt)).map((item) => item.id),
      ["m2"]
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("validates schedule time in the configured timezone", () => {
  const target = parseDailySummaryTime("18:30");
  assert.equal(localDateKey("2026-07-07T16:01:00.000Z", "Asia/Shanghai"), "2026-07-08");
  assert.equal(isDailySummaryDue(new Date("2026-07-07T10:29:00.000Z"), "Asia/Shanghai", target), false);
  assert.equal(isDailySummaryDue(new Date("2026-07-07T10:30:00.000Z"), "Asia/Shanghai", target), true);
  assert.throws(() => parseDailySummaryTime("25:00"));
});

test("rejects daily update IDs that are not backed by the supplied project and messages", () => {
  const project = {
    id: "p1",
    name: "测试项目",
    chatId: "chat_test",
    ownerId: "u_pm",
    createdAt: "2026-07-07T00:00:00.000Z",
    active: true,
    milestones: [{
      id: "kickoff",
      name: "启动会",
      ownerId: "unknown_owner",
      plannedFinishAt: "2099-12-31",
      dependencyIds: [],
      status: "未开始" as const,
      reminderCount: 0
    }]
  };
  const result = normalizeDailySummaryResult({
    summary: "今日完成启动会。",
    updates: [
      { sourceMessageId: "m1", milestoneId: "kickoff", status: "已完成", ownerId: "u_member", confidence: "high" },
      { sourceMessageId: "invented", milestoneId: "kickoff", status: "已完成", confidence: "high" },
      { sourceMessageId: "m1", milestoneId: "invented", status: "已完成", confidence: "high" }
    ]
  }, project, [message("m1", "2026-07-07T03:00:00.000Z", "启动会做完了")], new Set(["u_member"]));

  assert.equal(result.updates.length, 1);
  assert.equal(result.updates[0].ownerId, "u_member");
});

test("runs one daily summary per project date and holds high-confidence updates on uncontested nodes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "project-daily-runner-"));
  try {
    const store = new InMemoryTableStore();
    await store.saveTemplate("template", [{
      id: "kickoff",
      name: "启动会",
      ownerId: "u_owner",
      plannedFinishAt: "2026-07-08",
      dependencyIds: []
    }, {id:"design",name:"设计稿",ownerId:"u_owner",plannedFinishAt:"2026-07-10",dependencyIds:[]}]);
    const project = await store.createProjectFromTemplate({
      templateId: "template",
      projectName: "测试项目",
      chatId: "chat_test",
      ownerId: "u_pm"
    });
    const archive = new FileMessageArchive(join(directory, "archive.json"));
    await archive.append(message("m1", "2026-07-07T03:00:00.000Z", "启动会做完了"));
    await archive.append(message("m2", "2026-07-07T04:00:00.000Z", "设计稿可能需要调整"));
    const sent: string[] = [];
    const notifier: GroupNotifier = {
      async sendGroupMessage(_chatId, text) { sent.push(text); }
    };
    let syncCount = 0, pendingCount = 0;
    const runner = new DailySummaryRunner(
      { timeZone: "Asia/Shanghai", targetMinutes: 0, retentionDays: 30 },
      {
        store,
        archive,
        notifier,
        processor: new MessageProcessor(store, notifier),
        listMembers: async () => [{ id: "u_owner", name: "负责人" }],
        syncProject: async () => { syncCount += 1; },
        collectConfirmations: async (_project, items) => { pendingCount = items.length; return pendingCount; },
        summarizer: {
          async summarize() {
            return {
              summary: "**今日进展**\n- 启动会已完成。",
              updates: [
                {
                  sourceMessageId: "m1",
                  milestoneId: "kickoff",
                  status: "已完成",
                  confidence: "high",
                  reason: "消息明确说明完成"
                },
                {
                  sourceMessageId: "m2",
                  milestoneId: "design",
                  note: "可能需要复核",
                  confidence: "medium",
                  reason: "信息不够明确"
                }
              ]
            };
          }
        }
      }
    );

    const now = new Date("2026-07-07T12:00:00.000Z");
    const first = await runner.runDue(() => now);
    const second = await runner.runDue(() => now);
    assert.equal(first[0].status, "completed");
    assert.equal(first[0].updates, 0);
    assert.equal(pendingCount, 2);
    const run = await archive.getDailySummaryRun("chat_test","2026-07-07");
    assert.equal(run?.tableState,"unbound");
    assert.equal(run?.proposedCount,1);
    assert.equal(second[0].status, "already_completed");
    assert.equal((await store.getProject(project.id))?.milestones[0].status, "未开始");
    assert.equal(syncCount, 0);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /拟改 1 项，本次未写表/);
    assert.match(sent[0], /只写执行负责人、开始日期和理论日期/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("refreshes missed messages before the daily summary", async () => {
  const directory = await mkdtemp(join(tmpdir(), "project-daily-refresh-"));
  try {
    const store = new InMemoryTableStore();
    await store.saveTemplate("template", [{
      id: "kickoff",
      name: "启动会",
      ownerId: "u_owner",
      plannedFinishAt: "2026-07-08",
      dependencyIds: []
    }]);
    await store.createProjectFromTemplate({
      templateId: "template",
      projectName: "测试项目",
      chatId: "chat_test",
      ownerId: "u_pm"
    });
    const archive = new FileMessageArchive(join(directory, "archive.json"));
    const sent: string[] = [];
    let refreshCount = 0;
    const notifier: GroupNotifier = {
      async sendGroupMessage(_chatId, text) { sent.push(text); }
    };
    const runner = new DailySummaryRunner(
      { timeZone: "Asia/Shanghai", targetMinutes: 0, retentionDays: 30 },
      {
        store,
        archive,
        notifier,
        processor: new MessageProcessor(store, notifier),
        refreshMessages: async () => {
          refreshCount += 1;
          await archive.append(message("missed", "2026-07-07T03:00:00.000Z", "启动会正在进行"));
        },
        listMembers: async () => [],
        syncProject: async () => undefined,
        summarizer: {
          async summarize({ messages }) {
            assert.deepEqual(messages.map((item) => item.id), ["missed"]);
            return { summary: "今日启动会正在进行。", updates: [] };
          }
        }
      }
    );

    const result = await runner.runDue(() => new Date("2026-07-07T12:00:00.000Z"));
    assert.equal(result[0].status, "completed");
    assert.equal(refreshCount, 1);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /已复核 1 条群消息/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

for (const collaboration of [false, true]) {
  test(`silently skips zero messages and preserves later messages across restarts (${collaboration ? "collaboration" : "table"})`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "project-daily-empty-"));
    try {
      const store = new InMemoryTableStore();
      await store.saveTemplate("template", []);
      const project = await store.createProjectFromTemplate({templateId: "template", projectName: "测试项目", chatId: "chat_test", ownerId: "u_pm"});
      if (collaboration) {
        project.collaboration = {enabled: true, enabledAt: "2026-07-07T01:00:00Z"};
        await store.updateProject(project);
      }
      const archiveFile = join(directory, "archive.json");
      const archive = new FileMessageArchive(archiveFile);
      // Other groups and messages before re-enabling cannot trigger a summary.
      await archive.append({...message("other", "2026-07-07T03:00:00Z", "其他群"), chatId: "another_chat"});
      if (collaboration) await archive.append(message("before-enable", "2026-07-07T00:00:00Z", "旧讨论"));
      const sent: string[] = [];
      const summarized: string[][] = [];
      let memberCalls = 0, refreshCalls = 0;
      const notifier: GroupNotifier = {async sendGroupMessage(_chatId, text) { sent.push(text); }};
      const makeRunner = () => new DailySummaryRunner(
        {timeZone: "Asia/Shanghai", targetMinutes: 0, retentionDays: 30, stateFile: join(directory, "retries.json")},
        {store, archive: new FileMessageArchive(archiveFile), notifier,
          processor: new MessageProcessor(store, notifier),
          refreshMessages: async () => { refreshCalls++; },
          listMembers: async () => { memberCalls++; return []; },
          syncProject: async () => { assert.fail("must not write tables"); },
          collectConfirmations: async () => { assert.fail("must not collect confirmations"); },
          summarizer: {async summarize({messages}) {
            summarized.push(messages.map(m => m.id));
            return {summary: "今日进展", updates: [], pendingConfirmations: []};
          }}
        }
      );
      const now = new Date("2026-07-07T10:30:00.000Z");
      assert.equal((await makeRunner().runDue(() => now))[0].status, "skipped_empty");
      assert.equal((await makeRunner().runDue(() => now))[0].status, "already_completed");
      assert.equal(sent.length, 0);
      assert.equal(summarized.length, 0);
      assert.equal(memberCalls, 0);
      assert.equal(refreshCalls, 1);
      const run = await archive.getDailySummaryRun("chat_test", "2026-07-07");
      assert.equal(run?.messageCount, 0);
      assert.equal(run?.coveredThrough, now.toISOString());
      // Late evening messages stay available for the next scheduled report.
      await archive.append(message("after-skip", "2026-07-07T11:00:00Z", "新讨论"));
      assert.equal((await makeRunner().runDue(() => new Date("2026-07-08T10:30:00Z")))[0].status, "completed");
      assert.deepEqual(summarized, [["after-skip"]]);
      assert.equal(sent.length, 1);
      assert.match(sent[0], /已复核 1 条群消息/);
    } finally { await rm(directory, {recursive: true, force: true}); }
  });
}

test("retries durable confirmation capture for high-confidence evidence before delivery", async () => {
  const directory = await mkdtemp(join(tmpdir(), "project-daily-retry-"));
  try {
    const store = new InMemoryTableStore();
    await store.saveTemplate("template", [{ id: "kickoff", name: "启动会", ownerId: "u_owner", plannedFinishAt: "2026-07-08", dependencyIds: [] }]);
    await store.createProjectFromTemplate({ templateId: "template", projectName: "测试项目", chatId: "chat_test", ownerId: "u_pm" });
    const archive = new FileMessageArchive(join(directory, "archive.json"));
    await archive.append(message("retry-source", "2026-07-07T03:00:00.000Z", "启动会开始了"));
    let syncAttempts = 0;
    const sent: string[] = [];
    const notifier: GroupNotifier = { async sendGroupMessage(_chatId, text) { sent.push(text); } };
    const makeRunner = () => new DailySummaryRunner(
      { timeZone: "Asia/Shanghai", targetMinutes: 0, retentionDays: 30 },
      {
        store, archive, notifier, processor: new MessageProcessor(store),
        listMembers: async () => [],
        syncProject: async () => assert.fail("must not sync"),
        collectConfirmations: async () => { if (++syncAttempts === 1) throw new Error("temporary capture failure"); return 1; },
        summarizer: { async summarize() { return { summary: "启动会开始了", updates: [{ sourceMessageId: "retry-source", milestoneId: "kickoff", status: "进行中", confidence: "high", reason: "原消息明确说明" }] }; } }
      }
    );
    const now = new Date("2026-07-07T12:00:00.000Z");
    assert.equal((await makeRunner().runDue(() => now))[0].status, "failed");
    assert.equal(sent.length, 0);
    assert.equal(await archive.getDailySummaryRun("chat_test", "2026-07-07"), undefined);
    assert.equal((await makeRunner().runDue(() => now))[0].status, "completed");
    assert.equal(syncAttempts, 2);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /拟改 1 项，本次未写表/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

function message(id: string, sentAt: string, text: string): ChatMessage {
  return {
    id,
    chatId: "chat_test",
    senderId: "u_owner",
    senderName: "负责人",
    text,
    sentAt
  };
}

test("replacing a project during model inference suppresses old drafts and delivery",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"rebind-"));t.after(()=>rm(dir,{recursive:true,force:true}));
  const {FileTableStore}=await import("../src/adapters/fileTableStore.ts");
  const store=new FileTableStore(join(dir,"projects.json"));
  const archive=new FileMessageArchive(join(dir,"archive.json"));
  const input={templateId:"t",projectName:"old",chatId:"chat_test",ownerId:"pm",boundAt:"2026-07-07T02:00:00Z"};
  await store.saveTemplate("t",[{id:"id",name:"设计稿",dependencyIds:[],ownerId:"unknown_owner",plannedFinishAt:"2026-07-09"}]);
  await store.createProjectFromTemplate(input);
  await archive.append(message("previous","2026-07-07T01:00:00Z","旧消息"));
  await archive.append(message("current","2026-07-07T03:00:00Z","新消息"));
  const runner=new DailySummaryRunner({timeZone:"Asia/Shanghai",targetMinutes:0,retentionDays:30},{
    store,archive,listMembers:async()=>[],notifier:{sendGroupMessage:async()=>assert.fail("no delivery")},
    collectConfirmations:async()=>assert.fail("no drafts"),
    summarizer:{async summarize({messages}){
      assert.deepEqual(messages.map(x=>x.id),["current"]);
      await store.createProjectFromTemplate({...input,projectName:"new"});
      return {summary:"old",updates:[{sourceMessageId:"current",milestoneId:"id",confidence:"high",plannedFinishAt:"2026-07-20",reason:"date"}]};
    }}
  });
  assert.equal((await runner.runDue(()=>new Date("2026-07-07T12:00:00Z")))[0].status,"binding_changed");
  assert.equal((await store.getProjectByChatId("chat_test"))?.milestones[0].plannedFinishAt,"2026-07-09");
  assert.equal(await archive.getLatestDailySummaryRun("chat_test"),undefined);
});
