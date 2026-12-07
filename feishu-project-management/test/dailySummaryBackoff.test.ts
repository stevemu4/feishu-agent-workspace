import test from "node:test";
import assert from "node:assert/strict";
import { DailySummaryRunner, dailySummaryMessageUuid } from "../src/feishu/dailySummaryRunner.ts";

function runnerWith(summarize: () => Promise<any>, sent: Array<{ uuid?: string }> = []) {
  const project = { id: "p1", chatId: "oc_chat", active: true, name: "项目", milestones: [] };
  return new DailySummaryRunner({ timeZone: "Asia/Shanghai", targetMinutes: 0, retentionDays: 30, retryBaseMs: 10 * 60_000, maxAttemptsPerDay: 3 }, {
    store: { listActiveProjects: async () => [project], getProject: async () => project } as any,
    archive: {
      getDailySummaryRun: async () => undefined, getLatestDailySummaryRun: async () => undefined,
      listByLocalDate: async () => [{ id: "m1", chatId: "oc_chat", senderId: "u", text: "进展", sentAt: "2026-09-06T01:00:00Z" }],
      listAfter: async () => [], markDailySummaryRun: async () => undefined, pruneMessagesBefore: async () => undefined
    } as any,
    summarizer: { summarize } as any,
    notifier: { async sendGroupMessage(_c: string, _t: string, _m?: string[], o?: { uuid?: string }) { sent.push({ uuid: o?.uuid }); } },
    processor: {} as any, listMembers: async () => [], syncProject: async () => undefined
  });
}

test("a persistently failing project is not retried every minute and gives up after the cap", async () => {
  let calls = 0;
  const runner = runnerWith(async () => { calls++; throw new Error("model down"); });
  const start = Date.parse("2026-09-06T12:00:00Z");
  for (let minute = 0; minute < 240; minute++) await runner.runDue(() => new Date(start + minute * 60_000));
  assert.equal(calls, 3, "10m then 20m backoff, capped at 3 attempts per day instead of 240");
});

test("daily report is sent with a stable uuid so an ambiguous retry cannot double-post", async () => {
  const sent: Array<{ uuid?: string }> = [];
  const runner = runnerWith(async () => ({ summary: "今日进展", updates: [], pendingConfirmations: [] }), sent);
  await runner.runDue(() => new Date("2026-09-06T12:00:00Z"));
  assert.equal(sent[0].uuid, dailySummaryMessageUuid("oc_chat", "2026-09-06", "report"));
  assert.ok(sent[0].uuid!.length <= 50);
});

test("a blocked project cannot stop another group's current or next-day report, nor duplicate itself", { timeout: 2000 }, async () => {
  const projects = ['blocked', 'healthy'].map(id => ({ id, chatId: id, active: true, name: id, milestones: [] }));
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let blockedCalls = 0;
  let time = Date.parse('2026-11-02T11:00:00Z');
  const runs = new Map<string, any>();
  const sent: string[] = [];
  const runner = new DailySummaryRunner({timeZone: 'Asia/Shanghai', targetMinutes: 0, retentionDays: 30}, {
    store: {listActiveProjects: async () => projects, getProject: async (id: string) => projects.find(p => p.id === id)} as any,
    archive: {
      getDailySummaryRun: async (id: string, date: string) => runs.get(id + date),
      getLatestDailySummaryRun: async () => undefined,
      listByLocalDate: async (chatId: string) => [{id: "m1", chatId, senderId: "u", text: "进展", sentAt: new Date(time - 60_000).toISOString()}],
      markDailySummaryRun: async (run: any) => { runs.set(run.chatId + run.dateKey, run); },
      pruneMessagesBefore: async () => {}
    } as any,
    refreshMessages: async p => { if(p.id === 'blocked') { blockedCalls++; await blocked; } },
    notifier: {sendGroupMessage: async id => { sent.push(id); }},
    summarizer: {summarize: async () => ({summary: "今日进展", updates: [], pendingConfirmations: []})}, processor: {} as any, listMembers: async () => [], syncProject: async () => {}
  });
  const clock = () => new Date(time);
  const first = runner.runDue(clock);
  try {
    // Allow the healthy job to complete while the first job stays unresolved.
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(sent, ['healthy']);
    await runner.runDue(clock);
    assert.equal(blockedCalls, 1);
    assert.equal(sent.length, 1);
    time += 24 * 60 * 60_000;
    await runner.runDue(clock);
    assert.deepEqual(sent, ['healthy', 'healthy']);
    assert.equal(blockedCalls, 1);
  } finally { release(); await first; }
  assert.equal(sent.includes('blocked'), false, 'expired work must not send after resuming');
});
