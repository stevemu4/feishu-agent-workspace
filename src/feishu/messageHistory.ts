import type { ChatMessage } from "../core/types.ts";
import { getFeishuClient } from "./client.ts";
import { shouldIgnoreFeishuEvent, toChatMessage } from "./messageAdapter.ts";

export async function listChatMessagesSince(chatId: string, since: Date, until = new Date()): Promise<ChatMessage[]> {
  const messages: ChatMessage[] = [];
  let pageToken: string | undefined;
  do {
    const response = await getFeishuClient().im.v1.message.list({
      params: {
        container_id_type: "chat",
        container_id: chatId,
        start_time: String(Math.floor(since.getTime() / 1000)),
        end_time: String(Math.floor(until.getTime() / 1000)),
        sort_type: "ByCreateTimeAsc",
        page_size: 50,
        page_token: pageToken
      }
    });
    assertFeishuOk(response, "读取群历史消息");
    for (const item of response.data?.items || []) {
      const event = {
        sender: {
          sender_type: item.sender?.sender_type,
          sender_name: item.sender?.sender_name,
          sender_id: { open_id: item.sender?.id }
        },
        message: {
          message_id: item.message_id,
          chat_id: item.chat_id || chatId,
          content: item.body?.content || "",
          message_type: item.msg_type,
          create_time: item.create_time,
          parent_id: item.parent_id,
          root_id: item.root_id,
          mentions: (item.mentions || []).map((mention) => ({
            id: { open_id: mention.id },
            name: mention.name
          }))
        }
      };
      if (!shouldIgnoreFeishuEvent(event)) messages.push(toChatMessage(event));
    }
    pageToken = response.data?.has_more ? response.data.page_token : undefined;
  } while (pageToken);
  return messages;
}

function assertFeishuOk(response: { code?: number; msg?: string }, action: string): void {
  if (response.code && response.code !== 0) {
    throw new Error(`${action}失败：${response.msg || response.code}`);
  }
}
