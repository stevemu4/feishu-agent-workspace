import type { ChatMessage, ChatUser } from "./types.ts";

export interface MentionResponseRecord {
  id: string;
  chatId: string;
  sourceMessageId: string;
  requesterId: string;
  requesterName?: string;
  targetId: string;
  targetName: string;
  sourceText: string;
  mentionedAt: string;
  dueAt: string;
  respondedAt?: string;
  remindedAt?: string;
}

export interface MentionResponseStore {
  observe(message: ChatMessage, targets: ChatUser[], timeoutHours: number): Promise<{ created: number; resolved: number }>;
  resolveReaction(sourceMessageId: string, targetId: string, reactedAt: string): Promise<{ chatId: string; resolved: boolean } | undefined>;
  listDue(now: Date): Promise<MentionResponseRecord[]>;
  getDue(id: string, now: Date): Promise<MentionResponseRecord | undefined>;
  markReminded(id: string, remindedAt: string): Promise<void>;
}

export function mentionResponseId(sourceMessageId: string, targetId: string): string {
  return `${sourceMessageId}:${targetId}`;
}

export function normalizeMentionTargets(message: ChatMessage): ChatUser[] {
  const targets = new Map<string, ChatUser>();
  for (const candidate of message.candidateUsers || []) {
    const id = candidate.id.trim();
    const name = candidate.name.trim();
    if (!id || !name || id === message.senderId || id.toLowerCase() === "all") continue;
    targets.set(id, { id, name });
  }
  return [...targets.values()];
}

export function formatMentionResponseReminder(record: MentionResponseRecord, timeoutHours: number): string {
  const excerpt = compactExcerpt(record.sourceText);
  return [
    `这条 @ 消息已经超过 ${formatHours(timeoutHours)} 没有看到你的回应，请抽空确认一下。`,
    excerpt ? `原消息：${excerpt}` : undefined
  ].filter(Boolean).join("\n");
}

function compactExcerpt(text: string, maxChars = 180): string {
  const compact = text.replace(/@_user_\d+/g, "").replace(/\s+/g, " ").trim();
  if (!compact) return "";
  return compact.length > maxChars ? `${compact.slice(0, maxChars - 1)}…` : compact;
}

function formatHours(hours: number): string {
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} 分钟`;
  return `${Number.isInteger(hours) ? hours : Number(hours.toFixed(1))} 小时`;
}
