import type { GroupNotifier } from "../core/types.ts";
import { getFeishuClient } from "./client.ts";
import { feishuConfig } from "./config.ts";

export class FeishuGroupNotifier implements GroupNotifier {
  async sendGroupMessage(chatId: string, text: string, mentionUserIds: string[] = [], options: { uuid?: string } = {}): Promise<void> {
    const mentionLine = [...new Set(mentionUserIds)]
      .map((id) => feishuConfig.projectUserIdMap.get(id) || id)
      .filter((id) => Boolean(id) && id !== "unknown_owner")
      .map((id) => `<at id=${id}></at>`)
      .join(" ");
    const content = `${mentionLine ? `${mentionLine}\n` : ""}${text}`;

    await this.sendCard(chatId, JSON.parse(buildCard(content)), options.uuid);
  }

  async sendCard(chatId: string, card: Record<string, unknown>, uuid?: string): Promise<string> {
    const response = await getFeishuClient().im.v1.message.create({
      params: {
        receive_id_type: "chat_id"
      },
      data: {
        receive_id: chatId,
        msg_type: "interactive",
        content: JSON.stringify(card),
        // Feishu drops a repeated uuid within its dedupe window, so a retry
        // after an ambiguous timeout cannot post the same daily report twice.
        ...(uuid ? { uuid } : {})
      }
    });
    if (response.code && response.code !== 0) {
      throw new Error(`发送飞书群消息失败：${response.msg || response.code}`);
    }
    if (!response.data?.message_id) throw new Error("飞书未返回消息编号，发送结果待核验。");
    return response.data.message_id;
  }
}

function buildCard(markdown: string): string {
  return JSON.stringify({
    config: {
      wide_screen_mode: true,
      update_multi: true
    },
    header: {
      template: "blue",
      title: {
        tag: "plain_text",
        content: "项目进度管理"
      }
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: markdown
        }
      }
    ]
  });
}
