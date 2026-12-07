import { safeError } from "../core/safeLog.ts";
import type { ChatMessage, ChatUser, MessageContext } from "../core/types.ts";
import { getFeishuClient } from "./client.ts";
import { extractMentionedUsers, toChatMessage } from "./messageAdapter.ts";

const MEMBER_CACHE_TTL_MS = 10 * 60_000;
const memberCache = new Map<string, { expiresAt: number; users: ChatUser[] }>();

export async function enrichMessageCandidates(event: any, message: ChatMessage): Promise<void> {
  const users = new Map<string, ChatUser>();
  for (const user of extractMentionedUsers(event)) users.set(user.id, user);

  const senderName = String(event?.sender?.sender_name || "").trim();
  if (message.senderId && senderName) {
    users.set(message.senderId, { id: message.senderId, name: senderName });
  }

  if (needsMemberResolution(message.text) && event?.message?.chat_type !== "p2p") {
    try {
      for (const user of await listChatMembers(message.chatId)) users.set(user.id, user);
    } catch (error) {
      console.warn("failed to resolve chat members for owner assignment", safeError(error));
    }
  }

  message.candidateUsers = [...users.values()];
}

export async function loadReplyContext(message: ChatMessage): Promise<MessageContext> {
  if (!message.replyToMessageId) return {};

  try {
    const response = await getFeishuClient().im.v1.message.get({
      path: { message_id: message.replyToMessageId },
      params: { user_id_type: "open_id" }
    });
    assertFeishuOk(response, "读取被回复消息");
    const item = response.data?.items?.[0];
    if (!item?.message_id || !item.chat_id) return {};

    return {
      replyTo: toChatMessage({
        message: {
          message_id: item.message_id,
          chat_id: item.chat_id,
          content: item.body?.content || "",
          message_type: item.msg_type,
          create_time: item.create_time,
          parent_id: item.parent_id,
          root_id: item.root_id,
          mentions: (item.mentions || []).map((mention) => ({
            id: { open_id: mention.id },
            name: mention.name
          }))
        },
        sender: {
          sender_id: { open_id: item.sender?.id },
          sender_name: item.sender?.sender_name
        }
      })
    };
  } catch (error) {
    console.warn("failed to load reply context", safeError(error));
    return {};
  }
}

export async function listChatMembers(chatId: string, forceRefresh = false): Promise<ChatUser[]> {
  const cached = memberCache.get(chatId);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached.users;

  const users: ChatUser[] = [];
  let pageToken: string | undefined;
  do {
    const response = await getFeishuClient().im.v1.chatMembers.get({
      path: { chat_id: chatId },
      params: {
        member_id_type: "open_id",
        page_size: 100,
        page_token: pageToken
      }
    });
    assertFeishuOk(response, "读取群成员");
    for (const item of response.data?.items || []) {
      if (item.member_id && item.name) users.push({ id: item.member_id, name: item.name });
    }
    pageToken = response.data?.has_more ? response.data.page_token : undefined;
  } while (pageToken);

  memberCache.set(chatId, {
    expiresAt: Date.now() + MEMBER_CACHE_TTL_MS,
    users
  });
  return users;
}

export function selectChatMembersByName(users: ChatUser[], name: string): ChatUser[] {
  const needle = normalizePersonName(name);
  const exact = users.filter((user) => normalizePersonName(user.name) === needle);
  if (exact.length) return exact;
  return users.filter((user) => {
    const candidate = normalizePersonName(user.name);
    return candidate.includes(needle) || needle.includes(candidate);
  });
}

function normalizePersonName(value: string): string {
  return value.toLowerCase().replace(/[\s·•_—-]/g, "").trim();
}

function needsMemberResolution(text: string): boolean {
  return /(执行负责人|负责人|责任人|由.+负责|交给|我负责|我来负责)/.test(text);
}

function assertFeishuOk(response: { code?: number; msg?: string }, action: string): void {
  if (response.code && response.code !== 0) {
    throw new Error(`${action}失败：${response.msg || response.code}`);
  }
}

