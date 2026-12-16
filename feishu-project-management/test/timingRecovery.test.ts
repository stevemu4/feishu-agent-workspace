import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { stripTypeScriptTypes } from "node:module";
import { DailySummaryRunner } from "../src/feishu/dailySummaryRunner.ts";
import { ReminderScanner } from "../src/core/reminderScanner.ts";
import { InMemoryTableStore } from "../src/adapters/inMemoryTableStore.ts";
import { withProjectMutation } from "../src/core/projectMutationQueue.ts";
import { isCollaborationGroup } from "../src/core/groupCollaboration.ts";

function dailyFixture() {
  let time = Date.parse("2026-10-13T10:30:00Z");
  const clock = () => new Date(time);
  const calls = { sends: 0, summaries: 0, confirmations: 0, writes: 0, runs: [] as any[] };
  const project = { id: "timing-project", chatId: "chat", active: true, name: "test", milestones: [] };
  const deps: any = {
    store: { listActiveProjects: async () => [project], getProject: async () => project },
    archive: {
      getDailySummaryRun: async () => undefined, getLatestDailySummaryRun: async () => undefined,
      listByLocalDate: async () => [{ id: "m", chatId: "chat", sentAt: "2026-10-13T09:00:00Z" }],
      listAfter: async () => [], pruneMessagesBefore: async () => {},
      markDailySummaryRun: async (run: any) => { calls.runs.push(run); }
    },
    refreshMessages: async () => {}, listMembers: async () => [],
    summarizer: { summarize: async () => { calls.summaries++; return {
      summary: "summary", updates: [{sourceMessageId: "m", milestoneId: "node", confidence: "high", plannedFinishAt: "2026-10-16"}],
      pendingConfirmations: [{ sourceMessageIds: ["m"], reason: "unclear" }]
    }; } },
    collectConfirmations: async () => { calls.confirmations++; return 1; },
    processor: { applyExtraction: async () => { calls.writes++; return { handled: true }; } },
    syncProject: async () => {},
    notifier: { sendGroupMessage: async () => { calls.sends++; } }
  };
  const runner = new DailySummaryRunner({timeZone: "Asia/Shanghai", targetMinutes: 1110, retentionDays: 30}, deps);
  return {runner, deps, calls, clock, advance: (ms: number) => { time += ms; }};
}

test("a daily run queued behind a project lock expires before reading history", async () => {
  const f = dailyFixture();
  let release!: () => void;
  let entered!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const held = withProjectMutation("timing-project", async () => { entered(); await new Promise<void>(resolve => { release = resolve; }); });
  await ready;
  let refreshes = 0;
  f.deps.refreshMessages = async () => { refreshes++; };
  const pending = f.runner.runDue(f.clock);
  f.advance(24 * 60 * 60_000);
  release(); await held;
  assert.equal((await pending)[0].status, "expired");
  assert.equal(refreshes, 0); assert.equal(f.calls.sends, 0);
});

for (const stage of ["history", "model", "confirmations", "binding recheck"] as const) {
  test(`daily run stops after ${stage} resumes on the next day`, async () => {
    const f = dailyFixture();
    const wake = () => f.advance(22 * 60 * 60_000);
    if (stage === "history") f.deps.refreshMessages = async () => wake();
    if (stage === "model") {
      const summarize = f.deps.summarizer.summarize;
      f.deps.summarizer.summarize = async () => { const result = await summarize(); wake(); return result; };
    }
    if (stage === "confirmations") f.deps.collectConfirmations = async () => { wake(); return 1; };
    if (stage === "binding recheck") {
      const get = f.deps.store.getProject;
      f.deps.store.getProject = async () => {
        if (f.calls.confirmations) wake();
        return get();
      };
    }
    assert.equal((await f.runner.runDue(f.clock))[0].status, "expired");
    assert.equal(f.calls.sends, 0); assert.equal(f.calls.runs.length, 0);
    assert.equal(f.calls.writes, 0);
    if (stage === "model") assert.equal(f.calls.confirmations, 0);
  });
}

test("same-day work older than fifty minutes expires and cannot restart every tick", async () => {
  const f = dailyFixture();
  f.deps.refreshMessages = async () => f.advance(50 * 60_000);
  assert.equal((await f.runner.runDue(f.clock))[0].status, "expired");
  assert.equal((await f.runner.runDue(f.clock))[0].status, "failed_gave_up");
  assert.equal(f.calls.sends, 0);
});

test("daily completion records real delivery time without advancing message coverage", async () => {
  const f = dailyFixture();
  f.deps.notifier.sendGroupMessage = async () => { f.calls.sends++; f.advance(2 * 60_000); };
  assert.equal((await f.runner.runDue(f.clock))[0].status, "completed");
  assert.equal(f.calls.runs[0].completedAt, "2026-10-13T10:32:00.000Z");
  assert.equal(f.calls.runs[0].coveredThrough, "2026-10-13T10:30:00.000Z");
  f.advance(24 * 60 * 60_000);
  f.deps.archive.getLatestDailySummaryRun = async () => f.calls.runs[0];
  let since = "";
  f.deps.archive.listAfter = async (_chat: string, from: string) => { since = from; return []; };
  await f.runner.runDue(f.clock);
  assert.equal(since, "2026-10-13T10:30:00.000Z");
});

async function reminderFixture(two = false) {
  const store = new InMemoryTableStore();
  await store.saveTemplate("t", [{ id: "launch", name: "上新日", ownerId: "owner", plannedFinishAt: "2026-10-16", dependencyIds: [] },
    ...(two ? [{ id: "second", name: "second", ownerId: "owner", plannedFinishAt: "2026-10-16", dependencyIds: [] }] : [])]);
  const project = await store.createProjectFromTemplate({templateId: "t", projectName: "test", chatId: "chat", ownerId: "owner"});
  return {store, project};
}

test("reminder checks current time after waiting and starts cooldown at actual send completion", async () => {
  const {store, project} = await reminderFixture();
  let time = Date.parse("2026-10-13T10:30:00Z"), sends = 0;
  const list = store.listActiveProjects.bind(store);
  store.listActiveProjects = async () => { time = Math.max(time, Date.parse("2026-10-14T08:07:00Z")); return list(); };
  const scanner = new ReminderScanner(store, {sendGroupMessage: async () => { sends++; time += 13 * 60 * 60_000; }});
  const clock = () => new Date(time);
  assert.equal((await scanner.scan({}, clock)).length, 1);
  assert.equal((await store.getProject(project.id))!.milestones[0].lastReminderAt, clock().toISOString());
  time += 60_000;
  assert.equal((await scanner.scan({}, clock)).length, 0);
  assert.equal(sends, 1);
});

test("a later send failure preserves the earlier milestone cooldown", async () => {
  const {store, project} = await reminderFixture(true);
  let sends = 0;
  const scanner = new ReminderScanner(store, {sendGroupMessage: async () => { if (++sends === 2) throw new Error("offline"); }});
  const clock = () => new Date("2026-10-14T08:07:00Z");
  await assert.rejects(scanner.scan({}, clock), /offline/);
  assert.equal((await store.getProject(project.id))!.milestones[0].reminderCount, 1);
  await scanner.scan({}, clock);
  assert.equal(sends, 3, "retry only the second milestone");
});

test("actual scheduled entry merges overlapping ticks and releases the guard on failure", async () => {
  const source = fs.readFileSync(new URL("../src/feishu/main.ts", import.meta.url), "utf8");
  const code = source.slice(source.indexOf("let scheduledScanRunning ="), source.indexOf("async function trackMentionResponse("));
  let calls = 0, fail = false, release!: () => void;
  const context = vm.createContext({ console: {log() {}, error() {}}, safeError: String, isCollaborationGroup,
    store: {listActiveProjects: async () => { if (fail) throw new Error("store down"); return [{id: "p"}]; }},
    scanProjectReminders: async () => { calls++; await new Promise<void>(resolve => { release = resolve; }); return []; }
  });
  vm.runInContext(stripTypeScriptTypes(code), context);
  const first = context.runScheduledScan();
  await Promise.resolve();
  await Promise.all(Array.from({length: 40}, () => context.runScheduledScan()));
  assert.equal(calls, 1); release(); await first;
  fail = true; await assert.rejects(context.runScheduledScan(), /store down/);
  fail = false; const next = context.runScheduledScan(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2); release(); await next;
});
