import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import vm from "node:vm";
import { stripTypeScriptTypes } from "node:module";
import { FileTableStore } from "../src/adapters/fileTableStore.ts";
import { FileMessageArchive } from "../src/adapters/fileMessageArchive.ts";
import { FileMentionResponseStore } from "../src/adapters/fileMentionResponseStore.ts";
import { InMemoryTableStore } from "../src/adapters/inMemoryTableStore.ts";
import { acceptsGroupMessage, isGroupMonitoringEnabled } from "../src/core/groupCollaboration.ts";
import { MessageProcessor } from "../src/core/messageProcessor.ts";
import { ReminderScanner } from "../src/core/reminderScanner.ts";
import { scanMentionResponses } from "../src/core/mentionResponseScanner.ts";
import { normalizeDailySummaryResult } from "../src/core/dailySummary.ts";
import type { ChatMessage, ProjectRecord, TableStore } from "../src/core/types.ts";
import { GroupCollaborationController, filterCollaborationMessages, parseGroupCollaborationCommand } from "../src/feishu/groupCollaborationController.ts";
import { DailySummaryRunner } from "../src/feishu/dailySummaryRunner.ts";
import { formatHelp, formatProjectManagementConsole, formatWelcomeMessage } from "../src/feishu/helpCenter.ts";
import { refreshProjectDeadlinesFromBitable, syncProjectToBitable } from "../src/feishu/progressTableSync.ts";
import { ConfirmationBitable } from "../src/feishu/confirmationBitable.ts";
import { DeepSeekDailySummarizer } from "../src/llm/deepseekDailySummarizer.ts";
import { canOperateProject, resolveTargetProject } from "../src/feishu/privateReminder.ts";
import * as messageAdapter from "../src/feishu/messageAdapter.ts";
import { parseHelpCommand, isProjectManagementCommand } from "../src/feishu/helpCenter.ts";
import { withProjectMutation } from "../src/core/projectMutationQueue.ts";
import { normalizeMentionTargets } from "../src/core/mentionResponseTracker.ts";

const enabledAt = "2026-10-26T01:00:00.000Z";
const now = new Date("2026-10-26T11:00:00.000Z");
const runtime = { directChat: false, reminderScanIntervalMinutes: 30, mentionResponseReminderEnabled: true,
  mentionResponseTimeoutHours: 4, dailySummaryTime: "18:30", dailySummaryTimeZone: "Asia/Shanghai",  briefingWebUrl: "https://example.com/briefing" };
const group = (chatId = "design"): ProjectRecord => ({ id: `group_${chatId}`, name: "设计群", groupName: "设计群", chatId,
  ownerId: "manager", createdAt: enabledAt, active: true, milestones: [], collaboration: { enabled: true, enabledAt } });
const message = (text: string, senderId = "manager", chatId = "design", sentAt = "2026-10-26T02:00:00.000Z"): ChatMessage =>
  ({ id: crypto.randomUUID(), text, senderId, chatId, sentAt });
function controller(store: TableStore, replies: string[], clock = () => new Date(enabledAt), failLookup = false) {
  return new GroupCollaborationController({ store, operators: new Set(["operator"]), clock,
    group: async () => { if (failLookup) throw new Error("lookup failed"); return { ownerId: "owner", managerIds: ["manager"], name: "设计群" }; },
    reply: async (_chat, text) => { replies.push(text); }, help: project => formatHelp({ topic: "collaboration" }, { ...runtime, project }) });
}

test("explicit collaboration commands accept rich-text prefix without interpreting ordinary discussion", () => {
  assert.deepEqual(parseGroupCollaborationCommand("text /群协作 开启"), { action: "开启" });
  assert.deepEqual(parseGroupCollaborationCommand("/群协作 关联 夏季主项目"), { action: "关联", target: "夏季主项目" });
  assert.equal(parseGroupCollaborationCommand("我觉得群协作应该开启"), undefined);
  assert.deepEqual(parseGroupCollaborationCommand("/群协作 启动"), { action: "help" });
});

test("only authorized group managers can enable; private commands and failed authority lookup cannot register", async () => {
  const store = new InMemoryTableStore(), replies: string[] = [], c = controller(store, replies);
  await c.handleText(message("/群协作 开启", "member"), false);
  assert.equal(await store.getProjectByChatId("design"), undefined);
  await c.handleText(message("/群协作 开启"), true);
  assert.equal(await store.getProjectByChatId("design"), undefined);
  await controller(store, replies, undefined, true).handleText(message("/群协作 开启"), false);
  assert.equal(await store.getProjectByChatId("design"), undefined);
  await c.handleText(message("/群协作 开启"), false);
  const created = (await store.getProjectByChatId("design"))!;
  assert.equal(created.ownerId, "manager"); assert.equal(created.collaboration?.enabled, true);
  assert.deepEqual(created.milestones, []); assert.equal(created.external, undefined);
  assert.match(replies.at(-1)!, /无需绑定表格/);
});

test("operator can register without a template; repeated and concurrent activation preserves owner and start boundary", async () => {
  const store = new InMemoryTableStore(), replies: string[] = [];
  await controller(store, replies, undefined, true).handleText(message("/群协作 开启", "operator"), false);
  const before = await store.getProjectByChatId("design");
  await Promise.all(["owner", "manager"].map(actor => controller(store, replies, () => now).handleText(message("/群协作 开启", actor), false)));
  assert.deepEqual(await store.getProjectByChatId("design"), before);
  assert.equal((await store.listActiveProjects()).length, 1);
});

test("table-backed group cannot be silently converted, disabled or replaced", async () => {
  const store = new InMemoryTableStore(), replies: string[] = [];
  const existing = { ...group(), collaboration: undefined, external: { bitableAppToken: "existing-table" } };
  await store.updateProject(existing);
  for (const action of ["开启", "关闭", "关联 主项目"]) await controller(store, replies).handleText(message(`/群协作 ${action}`), false);
  assert.deepEqual(await store.getProjectByChatId("design"), existing);
  assert.match(replies.at(-1)!, /保留现有项目和表格/);
});

test("registration persists; disable/re-enable never imports older or disabled-period messages", async () => {
  const dir = await mkdtemp(join(tmpdir(), "collaboration-store-"));
  try {
    const file = join(dir, "store.json"), replies: string[] = [];
    let store = new FileTableStore(file);
    await controller(store, replies).handleText(message("/群协作 开启"), false);
    store = new FileTableStore(file);
    let record = (await store.getProjectByChatId("design"))!;
    assert.equal(isGroupMonitoringEnabled(record), true);
    await controller(store, replies).handleText(message("/群协作 关闭", "member"), false);
    assert.equal(isGroupMonitoringEnabled(await store.getProjectByChatId("design")), true);
    await controller(store, replies).handleText(message("/群协作 关闭"), false);
    record = (await store.getProjectByChatId("design"))!;
    assert.equal(acceptsGroupMessage(record, now.toISOString()), false);
    await controller(store, replies, () => now).handleText(message("/群协作 开启"), false);
    record = (await new FileTableStore(file).getProjectByChatId("design"))!;
    assert.equal(acceptsGroupMessage(record, "2026-10-26T02:00:00.000Z"), false);
    assert.equal(acceptsGroupMessage(record, now.toISOString()), true);
    assert.deepEqual(filterCollaborationMessages(record, [message("old"), message("other group", "manager", "other", now.toISOString()), message("new", "manager", "design", now.toISOString())]).map(m => m.text), ["new"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("optional parent association requires authority on both sides and only stores organizational metadata", async () => {
  const store = new InMemoryTableStore(), replies: string[] = [], c = controller(store, replies);
  await store.updateProject(group());
  const parent = { ...group("main"), id: "parent", name: "主项目", ownerId: "someone-else", collaboration: undefined, external: { bitableAppToken: "parent-table" } };
  await store.updateProject(parent);
  await c.handleText(message("/群协作 关联 主项目"), false);
  assert.equal((await store.getProjectByChatId("design"))?.collaboration?.parentProjectId, undefined);
  parent.ownerId = "manager"; await store.updateProject(parent);
  await c.handleText(message("/群协作 关联 主项目", "member"), false);
  assert.equal((await store.getProjectByChatId("design"))?.collaboration?.parentProjectId, undefined);
  await c.handleText(message("/群协作 关联 主项目"), false);
  const child = (await store.getProjectByChatId("design"))!;
  assert.equal(child.collaboration?.parentProjectId, "parent");
  assert.equal(child.external, undefined); assert.deepEqual(child.milestones, []);
  assert.deepEqual(await store.getProject("parent"), parent);
  assert.equal(canOperateProject(child, "member", new Set()), false);
  assert.equal(resolveTargetProject([child], "设计群").kind, "matched");
  await c.handleText(message("/群协作 取消关联"), false);
  assert.equal((await store.getProjectByChatId("design"))?.collaboration?.parentProjectId, undefined);
});

test("collaboration daily summary is group-isolated and cannot mutate nodes, confirmations or Bitable even with malformed model updates", async () => {
  const dir = await mkdtemp(join(tmpdir(), "collaboration-daily-"));
  try {
    const store = new InMemoryTableStore(), archive = new FileMessageArchive(join(dir, "archive.json"));
    const record = group(); record.collaboration!.parentProjectId = "parent";
    await store.updateProject(record);
    await archive.append(message("before enabling", "manager", "design", "2026-10-26T00:00:00.000Z"));
    await archive.append(message("parent secret", "manager", "main"));
    const source = message("张三明天提交设计稿，颜色仍待确认"); await archive.append(source);
    const sent: Array<{ chat: string; text: string }> = [];
    const notifier = { sendGroupMessage: async (chat: string, text: string) => { sent.push({ chat, text }); } };
    const runner = new DailySummaryRunner({ timeZone: "Asia/Shanghai", targetMinutes: 0, retentionDays: 30 }, {
      store, archive, notifier, processor: new MessageProcessor(store), listMembers: async () => [],
      syncProject: async () => { assert.fail("collaboration must never sync any table"); },
      collectConfirmations: async () => { assert.fail("collaboration must never create table confirmations"); },
      summarizer: { summarize: async ({ project, messages }) => {
        assert.equal(project.chatId, "design"); assert.deepEqual(messages.map(m => m.id), [source.id]);
        return { summary: "**待办**\n张三明天提交设计稿。\n**待确认**\n颜色待确认。", updates: [{ sourceMessageId: source.id, milestoneId: "invented", confidence: "high", reason: "bad model", status: "已完成" }],
          pendingConfirmations: [{ sourceMessageIds: [source.id], reason: "bad model", proposed: {} }] };
      } }
    });
    assert.equal((await runner.runDue(() => now))[0].status, "completed");
    assert.equal((await runner.runDue(() => now))[0].status, "already_completed");
    assert.equal(sent.length, 1); assert.equal(sent[0].chat, "design"); assert.match(sent[0].text, /不读取或修改项目表/);
    assert.doesNotMatch(sent[0].text, /parent secret|待确认事项中心/);
    assert.deepEqual(await store.getProject(record.id), record);
    assert.equal((await archive.getDailySummaryRun("design", "2026-10-26"))?.appliedUpdateCount, 0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("disabled collaboration is skipped by the daily scheduler before history, inference and delivery", async () => {
  const store = new InMemoryTableStore(), record = group(); record.collaboration!.enabled = false; await store.updateProject(record);
  const fail = async () => assert.fail("disabled group must not run");
  const runner = new DailySummaryRunner({ timeZone: "Asia/Shanghai", targetMinutes: 0, retentionDays: 30 }, {
    store, archive: { pruneMessagesBefore: async () => {}, listByLocalDate: fail, listAfter: fail, append: fail,
      getDailySummaryRun: fail, getLatestDailySummaryRun: fail, markDailySummaryRun: fail },
    notifier: { sendGroupMessage: fail }, processor: new MessageProcessor(store), listMembers: fail,
    syncProject: fail, refreshMessages: fail, summarizer: { summarize: fail }
  });
  assert.deepEqual(await runner.runDue(() => now), []);
});

test("table entrypoints reject collaboration before network access even if external fields are accidentally present", async () => {
  const record = group(); record.external = { bitableAppToken: "must-not-be-used" };
  record.milestones = [{ id: "node", name: "设计稿", ownerId: "manager", plannedFinishAt: "2026-01-01", dependencyIds: [], status: "未开始", reminderCount: 0 }];
  await assert.rejects(syncProjectToBitable(record), /仅群协作/);
  await assert.rejects(refreshProjectDeadlinesFromBitable(record), /仅群协作/);
  const backend = new ConfirmationBitable({ pickTable: async () => assert.fail("network forbidden"), fields: async () => [], rows: async () => [], update: async () => assert.fail("network forbidden") });
  await assert.rejects(backend.apply(record, {} as any, { plannedFinishAt: "2026-10-27" }), /仅群协作/);
  const store = new InMemoryTableStore(); await store.updateProject(record);
  assert.deepEqual(await new ReminderScanner(store, { sendGroupMessage: async () => assert.fail("no milestone reminders") }).scan({}, () => now), []);
});

test("table-free mention reminders are persistent, scoped, one-shot, suppressed while closed and never replayed after re-enable", async () => {
  const dir = await mkdtemp(join(tmpdir(), "collaboration-mention-"));
  try {
    const store = new InMemoryTableStore(), file = join(dir, "waits.json"), waits = new FileMentionResponseStore(file);
    const record = group(); await store.updateProject(record); await store.updateProject(group("other"));
    for (const chatId of ["design", "other"]) await waits.observe(message("@张三 看设计稿", "manager", chatId), [{ id: "designer", name: "张三" }], 4);
    const sent: string[] = [], notifier = { sendGroupMessage: async (chat: string) => { sent.push(chat); } };
    const scan = () => scanMentionResponses({ waits: new FileMentionResponseStore(file), projects: store, notifier, timeoutHours: 4, chatId: "design", clock: () => now });
    record.collaboration!.enabled = false; await store.updateProject(record);
    assert.equal((await scan()).reminders, 0);
    record.collaboration = { enabled: true, enabledAt: "2026-10-26T03:00:00.000Z" }; await store.updateProject(record);
    assert.equal((await scan()).reminders, 0);
    await waits.observe(message("@张三 新设计稿", "manager", "design", "2026-10-26T04:00:00.000Z"), [{ id: "designer", name: "张三" }], 4);
    assert.equal((await scan()).reminders, 1); assert.equal((await scan()).reminders, 0);
    assert.deepEqual(sent, ["design"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("collaboration model request has a table-free contract and ignores any returned mutation proposals", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (_url, options) => {
      const payload = JSON.parse(String(options?.body));
      assert.match(payload.messages[0].content, /不写表/);
      assert.doesNotMatch(options!.body as string, /parent-private-id/);
      assert.deepEqual(JSON.parse(payload.messages[1].content).project.milestones, []);
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ summary: "设计方向已确定", updates: [{ milestoneId: "fake" }], pendingConfirmations: [{ reason: "fake" }] }) } }] }), { status: 200 });
    };
    const record = group(); record.collaboration!.parentProjectId = "parent-private-id";
    const result = await new DeepSeekDailySummarizer({ apiKey: "test", baseUrl: "https://example.invalid", model: "fake", timeoutMs: 100, maxMessages: 300 })
      .summarize({ project: record, messages: [message("设计方向已确定")], dateKey: "2026-10-26", members: [] });
    assert.deepEqual(result, { summary: "设计方向已确定", updates: [], pendingConfirmations: [] });
    assert.deepEqual(normalizeDailySummaryResult({ summary: "test", updates: [1], pendingConfirmations: [1] }, record, [], new Set()).updates, []);
  } finally { globalThis.fetch = original; }
});

test("help, welcome and private management explain table-free mode and preserve the closed state", () => {
  const record = group(); record.collaboration!.enabled = false;
  assert.match(formatWelcomeMessage(undefined, runtime), /群协作 开启/);
  assert.match(formatProjectManagementConsole([record]), /仅群协作（已关闭）/);
  for (const topic of ["overview", "project", "reminder", "daily", "confirmation", "collaboration"] as const) {
    const text = formatHelp({ topic }, { ...runtime, project: record });
    assert.match(text, /已关闭/); assert.match(text, /不读写项目表/);
  }
});

test("actual receive-message handler activates without @ and archives ordinary messages only after enable and before close", async () => {
  const dir = await mkdtemp(join(tmpdir(), "collaboration-ingress-"));
  try {
    const store = new InMemoryTableStore(), replies: string[] = [], archive = new FileMessageArchive(join(dir, "archive.json"));
    const waits = new FileMentionResponseStore(join(dir, "waits.json"));
    const source = readFileSync(new URL("../src/feishu/main.ts", import.meta.url), "utf8");
    const extract = (start: string, end: string) => source.slice(source.indexOf(start), source.indexOf(end));
    const code = extract("async function handleReceiveMessage(", "async function denyUnlessGroupManager(") +
      extract("async function trackMentionResponse(", "async function handleReactionCreated(") +
      extract("async function archiveMappedProjectMessage(", "async function backfillTodayProjectMessages(");
    const context = vm.createContext({ ...messageAdapter, parseHelpCommand, isProjectManagementCommand, formatHelp, helpRuntimeInfo: () => runtime,
      store, collaborationController: controller(store, replies), withProjectMutation, acceptsGroupMessage,
      isCollaborationGroup: (p: ProjectRecord) => Boolean(p?.collaboration), isGroupMonitoringEnabled,
      mentionResponseStore: waits, messageArchive: archive, normalizeMentionTargets,
      feishuConfig: { projectAutoCreate: false, mentionResponseReminderEnabled: true, mentionResponseTimeoutHours: 4 },
      seenMessageIds: new Map(), processingMessageIds: new Set(), recentDocumentReferencesByChat: new Map(),
      pruneSeenMessages() {}, loadReplyContext: async () => ({}), confirmationController: { handleText: async () => false },
      console: { log() {}, warn() {}, error() {} }, safeError: String,
      notifier: { sendGroupMessage: async (_chat: string, text: string) => { replies.push(text); } },
      replyWithGeneralChat: async () => assert.fail("ordinary group message must not become a general chat"),
      humanizeError: (error: Error) => { throw error; }
    });
    vm.runInContext(stripTypeScriptTypes(code), context);
    const event = (text: string, actor = "manager") => ({ sender: { sender_type: "user", sender_id: { open_id: actor } },
      message: { message_id: crypto.randomUUID(), chat_id: "design", chat_type: "group", message_type: "text",
        create_time: String(Date.parse("2026-10-26T02:00:00.000Z")), content: JSON.stringify({ text }),
        mentions: text.startsWith("看看") ? [{ id: { open_id: "designer" }, name: "设计师" }] : [] } });
    const mentionedCommand = (actor = "manager") => {
      const item = event("@_user_1 /群协作 开启", actor);
      item.message.mentions = [{ key: "@_user_1", id: { open_id: "test_bot" }, name: "项目进程管理" }] as any;
      return item;
    };
    await context.handleReceiveMessage(event("/提案 测试文档"));
    assert.match(replies.at(-1)!, /已移除/);
    await context.handleReceiveMessage(event("/宣讲会 测试文档"));
    assert.match(replies.at(-1)!, /独立网页/);
    assert.match(replies.at(-1)!, /https:\/\/example.com\/briefing/);
    assert.equal(await store.getProjectByChatId("design"), undefined);
    assert.deepEqual(await archive.listByLocalDate("design", "2026-10-26", "Asia/Shanghai"), []);
    await context.handleReceiveMessage(mentionedCommand("member"));
    assert.equal(await store.getProjectByChatId("design"), undefined);
    await context.handleReceiveMessage(mentionedCommand());
    assert.equal((await store.getProjectByChatId("design"))?.collaboration?.enabled, true);
    await context.handleReceiveMessage(event("看看这版设计"));
    assert.deepEqual((await archive.listByLocalDate("design", "2026-10-26", "Asia/Shanghai")).map(m => m.text), ["看看这版设计"]);
    assert.equal((await waits.listDue(now)).length, 1);
    await context.handleReceiveMessage(event("/群协作 关闭"));
    await context.handleReceiveMessage(event("关闭期间不收录"));
    assert.equal((await archive.listByLocalDate("design", "2026-10-26", "Asia/Shanghai")).length, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a frozen pre-disable daily payload is preserved for review but never replayed after re-enable", async () => {
  const dir = await mkdtemp(join(tmpdir(), "collaboration-frozen-"));
  try {
    const store = new InMemoryTableStore(), record = group(); record.collaboration!.enabledAt = "2026-10-26T10:50:00.000Z";
    await store.updateProject(record);
    const stateFile = join(dir, "retry.json");
    const oldState = { version: 1, entries: [[`${record.id}:2026-10-26`, { count: 1, nextAt: 0,
      delivery: { text: "old payload", kind: "report", startedAt: Date.parse("2026-10-26T10:40:00.000Z"), messageCount: 1, updates: 0 } }]] };
    writeFileSync(stateFile, JSON.stringify(oldState));
    const fail = async () => assert.fail("old frozen payload must not be read or sent");
    const runner = new DailySummaryRunner({ timeZone: "Asia/Shanghai", targetMinutes: 0, retentionDays: 30, stateFile }, {
      store, archive: new FileMessageArchive(join(dir, "archive.json")), processor: new MessageProcessor(store),
      notifier: { sendGroupMessage: fail }, syncProject: fail, refreshMessages: fail, listMembers: fail, summarizer: { summarize: fail }
    });
    assert.equal((await runner.runDue(() => now))[0].status, "delivery_needs_review");
    assert.deepEqual(JSON.parse(readFileSync(stateFile, "utf8")), oldState);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
