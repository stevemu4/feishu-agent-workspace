import { ConsoleGroupNotifier } from "../adapters/consoleNotifier.ts";
import { FileTableStore } from "../adapters/fileTableStore.ts";
import { LocalCliMessageListener } from "../adapters/localCliMessageListener.ts";
import { MessageProcessor } from "../core/messageProcessor.ts";
import { ReminderScanner } from "../core/reminderScanner.ts";
import { ensureDemoProject } from "./seed.ts";

const store = new FileTableStore(new URL("../../data/store.json", import.meta.url).pathname);
const notifier = new ConsoleGroupNotifier();
const processor = new MessageProcessor(store, notifier);
const scanner = new ReminderScanner(store, notifier);
const project = await ensureDemoProject(store);

console.log(`Local simulator ready. Project=${project.name}, chat=${project.chatId}`);
console.log("Commands: msg <userId> <message> | reply <userId> <replyToMessageId> <message> | scan | show | exit");

const listener = new LocalCliMessageListener(project.chatId, async (command) => {
  if (command === "scan") {
    const events = await scanner.scan();
    console.log(`scan events=${events.length}`);
    return;
  }
  if (command === "show") {
    const current = await store.getProjectByChatId(project.chatId);
    console.table(
      current?.milestones.map((item) => ({
        id: item.id,
        节点: item.name,
        负责人: item.ownerId,
        计划完成时间: item.plannedFinishAt,
        当前状态: item.status,
        提醒次数: item.reminderCount,
        最近更新来源: item.recentUpdateSource
      }))
    );
  }
});

for await (const message of listener.listen()) {
  const replyTo = message.replyToMessageId ? listener.getMessage(message.replyToMessageId) : undefined;
  const result = await processor.process(message, { replyTo });
  console.log(JSON.stringify(result, null, 2));
}
