import type { ChatMessage, ExtractionResult, MilestoneStatus, ProjectRecord } from "./types.ts";
import { isCollaborationGroup } from "./groupCollaboration.ts";
import { normalizeConfirmationCandidates, validConfirmationDate, type ConfirmationCandidate } from "./confirmation.ts";

export interface DailySummaryCandidate {
  sourceMessageId: string;
  milestoneId: string;
  status?: MilestoneStatus;
  ownerId?: string;
  plannedFinishAt?: string;
  note?: string;
  confidence: "low" | "medium" | "high";
  reason: string;
}

export interface DailySummaryResult {
  summary: string;
  updates: DailySummaryCandidate[];
  pendingConfirmations?: ConfirmationCandidate[];
}

export interface DailySummarizer {
  readonly maxMessages?: number;
  summarize(input: {
    project: ProjectRecord;
    messages: ChatMessage[];
    dateKey: string;
    members: Array<{ id: string; name: string }>;
  }): Promise<DailySummaryResult>;
}

export function localDateKey(value: Date | string, timeZone: string): string {
  const date = value instanceof Date ? value : new Date(value);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function localMinutesOfDay(value: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(value);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return Number(values.hour) * 60 + Number(values.minute);
}

export function parseDailySummaryTime(value: string): number {
  const match = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) throw new Error(`DAILY_SUMMARY_TIME 格式错误：${value}`);
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) throw new Error(`DAILY_SUMMARY_TIME 格式错误：${value}`);
  return hour * 60 + minute;
}

export function isDailySummaryDue(now: Date, timeZone: string, targetMinutes: number): boolean {
  return localMinutesOfDay(now, timeZone) >= targetMinutes;
}

export function normalizeDailySummaryResult(
  raw: any,
  project: ProjectRecord,
  messages: ChatMessage[],
  allowedOwnerIds: Set<string>
): DailySummaryResult {
  if (isCollaborationGroup(project)) return {
    summary: typeof raw?.summary === "string" && raw.summary.trim()
      ? raw.summary.trim().slice(0, 5000) : "今日暂无可确认的群协作进展。",
    updates: [], pendingConfirmations: []
  };
  const messageIds = new Set(messages.map((message) => message.id));
  const milestoneIds = new Set(project.milestones.map((milestone) => milestone.id));
  const updates: DailySummaryCandidate[] = [];

  for (const item of Array.isArray(raw?.updates) ? raw.updates : []) {
    const sourceMessageId = typeof item?.sourceMessageId === "string" ? item.sourceMessageId : "";
    const milestoneId = typeof item?.milestoneId === "string" ? item.milestoneId : "";
    const confidence = ["low", "medium", "high"].includes(item?.confidence) ? item.confidence : "low";
    if (!messageIds.has(sourceMessageId) || !milestoneIds.has(milestoneId)) continue;

    const status = isMilestoneStatus(item?.status) ? item.status : undefined;
    const ownerId = typeof item?.ownerId === "string" && allowedOwnerIds.has(item.ownerId)
      ? item.ownerId
      : undefined;
    const plannedFinishAt = validConfirmationDate(item?.plannedFinishAt)
      ? String(item.plannedFinishAt)
      : undefined;
    const note = typeof item?.note === "string" && item.note.trim() ? item.note.trim().slice(0, 500) : undefined;
    if (!status && !ownerId && !plannedFinishAt && !note) continue;

    updates.push({
      sourceMessageId,
      milestoneId,
      status,
      ownerId,
      plannedFinishAt,
      note,
      confidence,
      reason: String(item?.reason || "日终复核识别到进度变化")
    });
  }

  const summary = typeof raw?.summary === "string" && raw.summary.trim()
    ? raw.summary.trim()
    : "今日暂无可确认的项目进展。";
  return { summary: summary.slice(0, 5000), updates, pendingConfirmations: normalizeConfirmationCandidates(raw?.pendingConfirmations, project, messages, allowedOwnerIds) };
}

export function toExtractionResult(candidate: DailySummaryCandidate): ExtractionResult {
  return {
    relevant: true,
    milestoneId: candidate.milestoneId,
    status: candidate.status,
    ownerId: candidate.ownerId,
    plannedFinishAt: candidate.plannedFinishAt,
    note: candidate.note,
    confidence: candidate.confidence,
    reason: candidate.reason
  };
}

function isMilestoneStatus(value: unknown): value is MilestoneStatus {
  return ["未开始", "进行中", "待确认", "已完成", "已延期", "已阻塞"].includes(String(value));
}
