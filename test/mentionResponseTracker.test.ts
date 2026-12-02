import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileMentionResponseStore } from "../src/adapters/fileMentionResponseStore.ts";
import { formatMentionResponseReminder, normalizeMentionTargets } from "../src/core/mentionResponseTracker.ts";
import type { ChatMessage } from "../src/core/types.ts";

test("creates one pending record for each real mentioned person", async () => {
  await withStore(async (store) => {
    const source = message("m1", "ou_sender", "@张三 @所有人 请确认排期", "2026-09-01T00:00:00.000Z", [
      { id: "ou_zhang", name: "张三" },
      { id: "ou_sender", name: "发起人" },
      { id: "all", name: "所有人" },
      { id: "ou_zhang", name: "张三" }
    ]);

    const result = await store.observe(source, normalizeMentionTargets(source), 4);
    assert.deepEqual(result, { created: 1, resolved: 0 });
    assert.equal((await store.listDue(new Date("2026-09-01T03:59:59.999Z"))).length, 0);
    assert.equal((await store.listDue(new Date("2026-09-01T04:00:00.000Z"))).length, 1);
  });
});

test("any later message by the mentioned person in the same group resolves pending reminders", async () => {
  await withStore(async (store) => {
    const source = message("m1", "ou_sender", "@张三 请确认排期", "2026-09-01T00:00:00.000Z", [
      { id: "ou_zhang", name: "张三" }
    ]);
    await store.observe(source, normalizeMentionTargets(source), 4);

    const result = await store.observe(
      message("m2", "ou_zhang", "收到，今天确认", "2026-09-01T01:00:00.000Z"),
      [],
      4
    );
    assert.deepEqual(result, { created: 0, resolved: 1 });
    assert.equal((await store.listDue(new Date("2026-09-02T00:00:00.000Z"))).length, 0);
  });
});

test("messages in another group do not resolve the pending mention", async () => {
  await withStore(async (store) => {
    const source = message("m1", "ou_sender", "@张三 请确认排期", "2026-09-01T00:00:00.000Z", [
      { id: "ou_zhang", name: "张三" }
    ]);
    await store.observe(source, normalizeMentionTargets(source), 4);
    await store.observe({
      ...message("m2", "ou_zhang", "另一群的消息", "2026-09-01T01:00:00.000Z"),
      chatId: "chat_other"
    }, [], 4);

    assert.equal((await store.listDue(new Date("2026-09-01T04:00:00.000Z"))).length, 1);
  });
});

test("a sent reminder is terminal and is not returned again", async () => {
  await withStore(async (store) => {
    const source = message("m1", "ou_sender", "@张三 请确认排期", "2026-09-01T00:00:00.000Z", [
      { id: "ou_zhang", name: "张三" }
    ]);
    await store.observe(source, normalizeMentionTargets(source), 4);
    const [due] = await store.listDue(new Date("2026-09-01T04:00:00.000Z"));
    await store.markReminded(due.id, "2026-09-01T04:01:00.000Z");

    assert.equal((await store.listDue(new Date("2026-09-02T04:00:00.000Z"))).length, 0);
    assert.match(formatMentionResponseReminder(due, 4), /超过 4 小时/);
    assert.doesNotMatch(formatMentionResponseReminder(due, 4), /@_user_/);
    assert.match(formatMentionResponseReminder(due, 1 / 60), /超过 1 分钟/);
  });
});

test("only the mentioned person's reaction to the original message resolves that wait", async () => {
  await withStore(async (store) => {
    const source = message("m1", "ou_sender", "@张三 @李四 请确认", "2026-09-01T00:00:00.000Z", [
      { id: "ou_zhang", name: "张三" },
      { id: "ou_li", name: "李四" }
    ]);
    await store.observe(source, normalizeMentionTargets(source), 4);
    assert.equal(await store.resolveReaction("other_message", "ou_zhang", "2026-09-01T01:00:00.000Z"), undefined);
    assert.equal(await store.resolveReaction("m1", "ou_other", "2026-09-01T01:00:00.000Z"), undefined);
    assert.deepEqual(await store.resolveReaction("m1", "ou_zhang", "2026-09-01T01:00:00.000Z"), {
      chatId: "chat_project", resolved: true
    });
    assert.equal((await store.listDue(new Date("2026-09-01T04:00:00.000Z"))).length, 1);
    assert.equal((await store.listDue(new Date("2026-09-01T04:00:00.000Z")))[0].targetId, "ou_li");
  });
});

test("reaction cancellation survives restart and a stale scan snapshot", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mention-response-restart-"));
  try {
    const path = join(directory, "store.json");
    const first = new FileMentionResponseStore(path);
    const source = message("m1", "ou_sender", "@张三 请确认", "2026-09-01T00:00:00.000Z", [
      { id: "ou_zhang", name: "张三" }
    ]);
    await first.observe(source, normalizeMentionTargets(source), 4);
    const [snapshot] = await first.listDue(new Date("2026-09-01T04:00:00.000Z"));
    await first.resolveReaction("m1", "ou_zhang", "2026-09-01T03:59:00.000Z");
    const restarted = new FileMentionResponseStore(path);
    assert.equal(await restarted.getDue(snapshot.id, new Date("2026-09-01T04:01:00.000Z")), undefined);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a reaction before the mention or after a terminal reminder does not reopen it", async () => {
  await withStore(async (store) => {
    const source = message("m1", "ou_sender", "@张三 请确认", "2026-09-01T00:00:00.000Z", [
      { id: "ou_zhang", name: "张三" }
    ]);
    await store.observe(source, normalizeMentionTargets(source), 4);
    assert.equal((await store.resolveReaction("m1", "ou_zhang", "2026-08-31T23:00:00.000Z"))?.resolved, false);
    const [due] = await store.listDue(new Date("2026-09-01T04:00:00.000Z"));
    await store.markReminded(due.id, "2026-09-01T04:01:00.000Z");
    assert.equal((await store.resolveReaction("m1", "ou_zhang", "2026-09-01T05:00:00.000Z"))?.resolved, false);
  });
});

async function withStore(run: (store: FileMentionResponseStore) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "mention-response-store-"));
  try {
    await run(new FileMentionResponseStore(join(directory, "store.json")));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function message(
  id: string,
  senderId: string,
  text: string,
  sentAt: string,
  candidateUsers: ChatMessage["candidateUsers"] = []
): ChatMessage {
  return { id, chatId: "chat_project", senderId, text, sentAt, candidateUsers };
}
