import type { GroupNotifier } from "../core/types.ts";

export class ConsoleGroupNotifier implements GroupNotifier {
  readonly sent: Array<{ chatId: string; text: string; mentionUserIds: string[] }> = [];

  async sendGroupMessage(chatId: string, text: string, mentionUserIds: string[] = []): Promise<void> {
    this.sent.push({ chatId, text, mentionUserIds });
    console.log(`\n[Group:${chatId}] mentions=${mentionUserIds.join(",") || "-"}\n${text}\n`);
  }
}
