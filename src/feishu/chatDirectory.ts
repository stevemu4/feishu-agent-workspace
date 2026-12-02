import { safeError } from "../core/safeLog.ts";
import type { ProjectRecord, TableStore } from "../core/types.ts";
import { getFeishuClient } from "./client.ts";

export interface ChatDirectoryEntry {
  chatId: string;
  name?: string;
  mode: "p2p" | "group";
  ownerId?: string;
  managerIds?: string[];
}

export async function loadChatDirectoryEntry(chatId: string): Promise<ChatDirectoryEntry> {
  const response = await getFeishuClient().im.v1.chat.get({
    path: { chat_id: chatId },
    params: { user_id_type: "open_id" }
  });
  if (response.code && response.code !== 0) {
    throw new Error(`读取项目群名称失败：${response.msg || response.code}`);
  }
  return {
    chatId,
    name: response.data?.name?.trim() || undefined,
    mode: response.data?.chat_mode === "p2p" ? "p2p" : "group",
    ownerId: response.data?.owner_id,
    managerIds: response.data?.user_manager_id_list || []
  };
}

export async function loadChatName(chatId: string): Promise<string | undefined> {
  return (await loadChatDirectoryEntry(chatId)).name;
}

export async function listJoinedGroupChats(): Promise<ChatDirectoryEntry[]> {
  const chats: ChatDirectoryEntry[] = [];
  let pageToken: string | undefined;
  do {
    const response = await getFeishuClient().im.v1.chat.list({
      params: {
        user_id_type: "open_id",
        sort_type: "ByActiveTimeDesc",
        page_size: 100,
        page_token: pageToken
      }
    });
    if (response.code && response.code !== 0) {
      throw new Error(`读取机器人所在群列表失败：${response.msg || response.code}`);
    }
    for (const item of response.data?.items || []) {
      if (!item.chat_id || item.chat_status === "dissolved") continue;
      chats.push({
        chatId: item.chat_id,
        name: item.name?.trim() || undefined,
        mode: "group",
        ownerId: item.owner_id
      });
    }
    pageToken = response.data?.has_more ? response.data.page_token : undefined;
  } while (pageToken);
  return chats;
}

export async function hydrateProjectGroupNames(store: TableStore): Promise<ProjectRecord[]> {
  const projects = await store.listActiveProjects();
  for (const project of projects) {
    try {
      const chat = await loadChatDirectoryEntry(project.chatId);
      if (chat.mode === "p2p") {
        project.active = false;
        await store.updateProject(project);
        console.warn("archived project mapping created from a private chat", project.id);
        continue;
      }
      const groupName = chat.name;
      if (groupName && groupName !== project.groupName) {
        project.groupName = groupName;
        await store.updateProject(project);
      }
    } catch (error) {
      console.warn("failed to hydrate project group name", safeError(error));
    }
  }
  return store.listActiveProjects();
}
