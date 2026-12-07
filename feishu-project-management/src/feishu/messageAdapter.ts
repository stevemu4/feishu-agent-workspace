import type { ChatMessage, ChatUser } from "../core/types.ts";
import { feishuConfig } from "./config.ts";

export interface DocumentReference {
  url?: string;
  token?: string;
  title?: string;
}

export function shouldIgnoreFeishuEvent(event: any): boolean {
  const message = event?.message;
  const sender = event?.sender;
  const chatId = message?.chat_id;
  const senderType = sender?.sender_type;
  const senderOpenId = sender?.sender_id?.open_id;

  if (!message?.message_id || !chatId) return true;
  if (senderType === "app" || senderType === "bot") return true;
  if (feishuConfig.appOpenId && senderOpenId === feishuConfig.appOpenId) return true;
  if (feishuConfig.chatWhitelist.size > 0 && !feishuConfig.chatWhitelist.has(chatId)) return true;
  return false;
}

export function toChatMessage(event: any): ChatMessage {
  const message = event.message;
  return {
    id: message.message_id,
    chatId: message.chat_id,
    senderId: event.sender?.sender_id?.open_id || event.sender?.sender_id?.user_id || "",
    senderName: String(event.sender?.sender_name || "").trim() || undefined,
    text: normalizeMessageText(message),
    sentAt: message.create_time ? new Date(Number(message.create_time)).toISOString() : new Date().toISOString(),
    replyToMessageId: message.parent_id || message.root_id || undefined,
    messageType: message.message_type || message.msg_type,
    imageKey: imageKeyFromMessage(message),
    candidateUsers: extractMentionedUsers(event)
  };
}

export function extractMentionedUsers(event: any): ChatUser[] {
  const users = new Map<string, ChatUser>();
  for (const mention of event?.message?.mentions || []) {
    const id = String(
      mention?.id?.open_id ||
      mention?.id?.user_id ||
      mention?.id ||
      ""
    ).trim();
    const name = String(mention?.name || "").trim();
    if (!id || !name || id === feishuConfig.appOpenId || feishuConfig.botMentionNames.includes(name)) continue;
    users.set(id, { id, name });
  }
  return [...users.values()];
}

export function isBotMentioned(event: any): boolean {
  const mentions = event?.message?.mentions || [];
  return mentions.some((mention: any) => {
    const openId = mention?.id?.open_id;
    const name = String(mention?.name || "").trim();
    if (feishuConfig.appOpenId && openId === feishuConfig.appOpenId) return true;
    return feishuConfig.botMentionNames.includes(name);
  });
}

export function isDirectChat(event: any): boolean {
  const chatType = event?.message?.chat_type;
  return chatType === "p2p" || chatType === "private";
}

export function isManualScanCommand(text: string): boolean {
  if (isReminderCapabilityQuestion(text)) return false;
  return /(扫描(?:一下)?(?:项目)?进度|检查(?:一下)?进度|跑一下(?:扫描)?|立即催办|开始催办|去催人|帮我催(?:一下)?|催一下|提醒(?:一下)?负责人|追一下进度|scan)/i.test(text);
}

export function isReminderCapabilityQuestion(text: string): boolean {
  const reminder = /(催人|催办|提醒负责人|自动提醒)/;
  return reminder.test(text) && (
    /(能不能|可不可以|是否|能否|会不会|支不支持|支持不支持)/.test(text) ||
    /(能|可以|会|支持).{0,8}(催人|催办|提醒负责人|自动提醒)/.test(text) ||
    /(催人|催办|提醒负责人|自动提醒).{0,4}[吗么嘛？?]/.test(text)
  );
}

export function isShowTableCommand(text: string): boolean {
  return /(项目表|进度表|当前进度|show)/i.test(text);
}

export function isSelfProjectOwnerCommand(text: string): boolean {
  return /(我是|由我担任|我来当).{0,6}(项目负责人|项目经理)/.test(text);
}

export function isPlanProjectCommand(text: string): boolean {
  return /(阅读|读一下|读取|根据|按照).{0,12}(方案|文档)/.test(text) && /(项目进度表|进度表|项目表)/.test(text);
}

export interface BriefingCommand {
  help: boolean;
  instruction?: string;
}

export function isRetiredProposalCommand(text: string): boolean {
  return /(?:^|\s)\/(?:提案|proposal)(?:\s|$)/i.test(text.trim());
}

export function parseBriefingCommand(text: string): BriefingCommand | undefined {
  const normalized = text.trim();
  const match = normalized.match(/(?:^|\s)\/(?:宣讲会|briefing)(?:\s+|$)([\s\S]*)/i);
  if (!match) return undefined;
  const instruction = String(match[1] || "").trim();
  return {
    help: /^(?:帮助|help|怎么用|用法)$/i.test(instruction),
    instruction: instruction || undefined
  };
}

export function isBriefingCommand(text: string): boolean {
  return Boolean(parseBriefingCommand(text));
}

export function parseBindProjectTableCommand(text: string): { source: string } | undefined {
  if (!/(绑定项目表|关联项目表|重新绑定项目表)/.test(text)) return undefined;
  const source = text.match(/https?:\/\/\S+/)?.[0] || text.match(/\b[A-Za-z0-9]{18,}\b/)?.[0];
  return source ? { source } : undefined;
}

export function isBindProjectTableCommand(text: string): boolean {
  return /(绑定项目表|关联项目表|重新绑定项目表)/.test(text);
}

export function extractImageKey(event: any): string | undefined {
  return imageKeyFromMessage(event?.message);
}

function imageKeyFromMessage(message: any): string | undefined {
  if (!message || (message.message_type !== "image" && message.msg_type !== "image")) return undefined;
  const content = parseContent(message.content ?? message.body?.content);
  return typeof content.image_key === "string" ? content.image_key : undefined;
}

export function parseBindTemplateCommand(text: string): { source: string } | undefined {
  if (!/(绑定模板|使用模板|设置模板|接入模板|导入模板)/.test(text)) return undefined;
  const source = text.match(/https?:\/\/\S+/)?.[0] || text.match(/\b(?:base|app|bascn|tbl)[A-Za-z0-9_-]+\b/)?.[0];
  return source ? { source } : undefined;
}

export function isBindTemplateCommand(text: string): boolean {
  return /(绑定模板|使用模板|设置模板|接入模板|导入模板)/.test(text);
}

export function parseCreateProjectCommand(text: string): { projectName: string } | undefined {
  const direct = text.match(/(?:新建项目|创建项目|建立项目|初始化项目|生成项目表|建立进度表)\s*[:：]?\s*(.+)?/);
  if (direct) return { projectName: cleanProjectName(direct[1] || "") };

  if (/(建|创建|建立|生成).{0,8}(项目表|进度表)/.test(text)) {
    const named = text.match(/(?:叫|名称是|名字是|项目名是)\s*[:：]?\s*([^，。！？\s]+)/);
    return { projectName: cleanProjectName(named?.[1] || "") };
  }

  return undefined;
}

function normalizeMessageText(message: any): string {
  const raw = parseContent(message.content);
  const messageType = String(message.message_type || message.msg_type || "");
  const values = messageType === "post"
    ? extractPostVisibleText(raw)
    : collectVisibleMessageText(raw);
  const text = values
    .map((item) => typeof item === "string" ? item : "")
    .map((item) => item.trim())
    .filter(Boolean);
  // Text events carry @ mentions as keys (e.g. @_user_1), not display names.
  // Remove only keys verified as this bot; retain human mentions for evidence.
  const botKeys = new Set<string>((message.mentions || [])
    .filter((mention: any) =>
      (feishuConfig.appOpenId && mention?.id?.open_id === feishuConfig.appOpenId) ||
      feishuConfig.botMentionNames.includes(String(mention?.name || "").trim()))
    .map((mention: any) => String(mention.key || ""))
    .filter(Boolean));
  const visibleText = [...new Set(text)].join(" ")
    .replace(/@_user_\d+\b/g, key => botKeys.has(key) ? "" : key);
  return stripMentionText(visibleText);
}

function extractPostVisibleText(raw: Record<string, any>): string[] {
  const root = raw.post && typeof raw.post === "object" ? raw.post : raw;
  const localized = [root.zh_cn, root.en_us, root.ja_jp]
    .find((item) => item && typeof item === "object") ||
    Object.values(root).find((item) => item && typeof item === "object" && ("content" in item || "title" in item)) ||
    root;
  return [localized.title, ...collectPostElementText(localized.content)]
    .filter((item): item is string => typeof item === "string" && Boolean(item.trim()));
}

function collectPostElementText(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value.flatMap((item) => collectPostElementText(item));
  if (typeof value !== "object") return [];

  const element = value as Record<string, unknown>;
  const tag = String(element.tag || "").toLowerCase();
  if (["img", "media", "emotion", "at"].includes(tag)) return [];
  if (["text", "a", "markdown", "md"].includes(tag)) {
    return typeof element.text === "string" ? [element.text] : [];
  }
  return [element.content, element.text]
    .flatMap((item) => typeof item === "string" ? [item] : collectPostElementText(item));
}

function collectVisibleMessageText(value: unknown, key = ""): string[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value.flatMap((item) => collectVisibleMessageText(item, key));
  if (typeof value === "string") {
    return ["text", "title", "name", "file_name"].includes(key) || !key ? [value] : [];
  }
  if (typeof value !== "object") return [];

  return Object.entries(value as Record<string, unknown>).flatMap(([childKey, item]) =>
    collectVisibleMessageText(item, childKey)
  );
}

export function extractDocumentReferences(event: any): DocumentReference[] {
  const content = parseContent(event?.message?.content);
  const values = collectStringFields(content);
  const mentions = event?.message?.mentions || [];
  for (const mention of mentions) {
    values.push(...collectStringFields(mention));
  }

  const refs = new Map<string, DocumentReference>();
  for (const value of values) {
    for (const url of value.match(/https?:\/\/[^\s"'<>]+/g) || []) {
      const token = tokenFromUrl(url);
      const key = token || url;
      refs.set(key, { url, token, title: content.title || content.name });
    }

    const token = tokenFromUrl(value) || value.match(/\b(?:[A-Za-z0-9]{18,}|doxcn[A-Za-z0-9]+|wikcn[A-Za-z0-9]+)\b/)?.[0];
    if (token && !refs.has(token)) refs.set(token, { token, title: content.title || content.name });
  }

  return [...refs.values()];
}

export function extractDocumentReferencesFromText(text: string, title?: string): DocumentReference[] {
  const refs = new Map<string, DocumentReference>();
  for (const url of text.match(/https?:\/\/[^\s"'<>]+/g) || []) {
    const token = tokenFromUrl(url);
    if (token) refs.set(token, { url, token, title });
  }
  const token = tokenFromUrl(text);
  if (token && !refs.has(token)) refs.set(token, { token, title });
  return [...refs.values()];
}

function parseContent(content: unknown): Record<string, any> {
  if (!content) return {};
  if (typeof content === "object") return content as Record<string, any>;
  try {
    return JSON.parse(String(content));
  } catch {
    return { text: String(content) };
  }
}

function collectStringFields(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (typeof value === "string") return [value];
  if (typeof value === "number" || typeof value === "boolean") return [String(value)];
  if (Array.isArray(value)) return value.flatMap((item) => collectStringFields(item));
  if (typeof value === "object") return Object.values(value as Record<string, unknown>).flatMap((item) => collectStringFields(item));
  return [];
}

function tokenFromUrl(value: string): string | undefined {
  return (
    value.match(/\/(?:wiki|docx|docs|doc|base)\/([A-Za-z0-9]+)/)?.[1] ||
    value.match(/[?&](?:token|obj_token|app_token)=([A-Za-z0-9]+)/)?.[1] ||
    undefined
  );
}

function stripMentionText(text: string): string {
  let stripped = text;
  for (const name of feishuConfig.botMentionNames) {
    stripped = stripped.replaceAll(`@${name}`, "");
  }
  return stripped.replace(/<at[^>]*>.*?<\/at>/g, "").trim();
}

function cleanProjectName(value: string): string {
  return value
    .replace(/^(一个|个|新的|新)?(项目表|进度表|项目)?/, "")
    .replace(/^(表)?\s*(叫|名称是|名字是|项目名是)\s*[:：]?/, "")
    .replace(/[好吗吧呢呀？?！!。.\s]+$/g, "")
    .trim();
}
