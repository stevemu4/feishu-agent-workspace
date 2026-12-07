import { ConsoleGroupNotifier } from "../adapters/consoleNotifier.ts";
import { InMemoryTableStore } from "../adapters/inMemoryTableStore.ts";
import { MessageProcessor } from "../core/messageProcessor.ts";
import { ReminderScanner } from "../core/reminderScanner.ts";
import type { ChatMessage } from "../core/types.ts";
import { ensureDemoProject } from "./seed.ts";

const store = new InMemoryTableStore();
const notifier = new ConsoleGroupNotifier();
const processor = new MessageProcessor(store, notifier);
const scanner = new ReminderScanner(store, notifier);
const project = await ensureDemoProject(store);

console.log("Created project:");
console.log(JSON.stringify(project, null, 2));

const messages: ChatMessage[] = [
  {
    id: "m_001",
    chatId: "chat_demo",
    senderId: "u_zhang",
    text: "启动会做完了，请确认",
    sentAt: "2026-07-07T10:00:00.000Z"
  },
  {
    id: "m_002",
    chatId: "chat_demo",
    senderId: "u_li",
    text: "方案定稿这周五能弄完",
    sentAt: "2026-07-07T11:00:00.000Z"
  },
  {
    id: "m_003",
    chatId: "chat_demo",
    senderId: "u_wang",
    text: "今天天气不错，大家辛苦",
    sentAt: "2026-07-07T12:00:00.000Z"
  }
];

for (const message of messages) {
  const result = await processor.process(message);
  console.log(`Processed ${message.id}:`);
  console.log(JSON.stringify(result, null, 2));
}

console.log("Reminder scan at 2026-07-11:");
const events = await scanner.scan({}, () => new Date("2026-07-11T02:00:00.000Z"));
console.log(JSON.stringify(events, null, 2));

const updated = await store.getProject(project.id);
console.log("Current project table:");
console.table(
  updated?.milestones.map((item) => ({
    节点: item.name,
    负责人: item.ownerId,
    计划完成时间: item.plannedFinishAt,
    依赖节点: item.dependencyIds.join(","),
    当前状态: item.status,
    提醒次数: item.reminderCount,
    最近更新来源: item.recentUpdateSource
  }))
);
