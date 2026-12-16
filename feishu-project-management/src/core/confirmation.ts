import { acceptsGroupMessage } from "./groupCollaboration.ts";
import { createHash } from "node:crypto";
import type { ChatMessage, MilestoneRecord, ProjectRecord } from "./types.ts";
import type { DailySummaryCandidate, DailySummaryResult } from "./dailySummary.ts";

export type ConfirmationPatch = { ownerId?: string; startDate?: string; plannedFinishAt?: string };
export type ConfirmationStatus = "pending" | "deferred" | "applying" | "confirmed";
export interface ConfirmationCandidate {
  sourceMessageIds: string[];
  milestoneId?: string;
  reason: string;
  proposed: ConfirmationPatch;
}
export interface ConfirmationItem extends ConfirmationCandidate {
  id: string;
  projectId: string;
  chatId: string;
  binding: string;
  projectName: string;
  milestoneName?: string;
  evidence: Array<Pick<ChatMessage, "id" | "senderName" | "sentAt" | "text">>;
  baseline: ConfirmationPatch;
  target?: { tableId: string; recordId: string };
  ownerNames: Record<string, string>;
  status: ConfirmationStatus;
  revision: number;
  createdAt: string;
  updatedAt: string;
  decidedBy?: string;
  decidedAt?: string;
  lastError?: string;
  approved?: ConfirmationPatch;
  history: Array<{ at: string; actorId: string; action: string; patch?: ConfirmationPatch }>;
}
export const fingerprint = (value: string) => createHash("sha256").update(value).digest("hex");
export const bindingKey = (project: ProjectRecord) => {
  const identity = `${project.id}:${project.chatId}:${project.external?.bitableAppToken || ""}`;
  const version = project.collaboration?.enabledAt || (!project.external?.tableId && project.boundAt === project.createdAt ? undefined : project.boundAt);
  return fingerprint(version ? `${identity}:${version}:${project.external?.tableId || ""}` : identity);
};

export function validConfirmationDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export function normalizeConfirmationPatch(raw: any, allowedOwners?: Set<string>): ConfirmationPatch {
  const patch: ConfirmationPatch = {};
  if (typeof raw?.ownerId === "string" && (!allowedOwners || allowedOwners.has(raw.ownerId))) patch.ownerId = raw.ownerId;
  if (validConfirmationDate(raw?.startDate)) patch.startDate = raw.startDate;
  if (validConfirmationDate(raw?.plannedFinishAt)) patch.plannedFinishAt = raw.plannedFinishAt;
  return patch;
}
export function baselineFromMilestone(milestone?: MilestoneRecord): ConfirmationPatch {
  if (!milestone) return {};
  return {
    ...(milestone.ownerId && milestone.ownerId !== "unknown_owner" ? { ownerId: milestone.ownerId } : {}),
    ...(milestone.actualStartAt ? { startDate: new Date(milestone.actualStartAt).toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" }) } : {}),
    ...(validConfirmationDate(milestone.plannedFinishAt) && milestone.plannedFinishAt !== "2099-12-31" ? { plannedFinishAt: milestone.plannedFinishAt } : {})
  };
}
export function normalizeConfirmationCandidates(raw: unknown, project: ProjectRecord, messages: ChatMessage[], allowedOwners: Set<string>): ConfirmationCandidate[] {
  const sourceIds = new Set(messages.filter((m) => m.chatId === project.chatId).map((m) => m.id));
  return (Array.isArray(raw) ? raw : []).slice(0, 50).flatMap((item: any) => {
    const sourceMessageIds = [...new Set<string>((Array.isArray(item?.sourceMessageIds) ? item.sourceMessageIds : []).filter((id: unknown) => typeof id === "string" && sourceIds.has(id)))].slice(0, 8);
    if (!sourceMessageIds.length || typeof item?.reason !== "string" || !item.reason.trim()) return [];
    const milestoneId = project.milestones.some((m) => m.id === item.milestoneId) ? item.milestoneId : undefined;
    return [{ sourceMessageIds, milestoneId, reason: item.reason.trim().slice(0, 600), proposed: normalizeConfirmationPatch(item.proposed, allowedOwners) }];
  });
}

// All candidates for a conflicting milestone are held for a person, including
// high-confidence candidates that disagree about an owner or deadline.
export function partitionDailyConfirmations(result: DailySummaryResult): { automatic: DailySummaryCandidate[]; pending: ConfirmationCandidate[] } {
  const pending = [...(result.pendingConfirmations || [])];
  const held = new Set(pending.map((item) => item.milestoneId).filter(Boolean));
  const values = new Map<string, Set<string>>();
  for (const update of result.updates) {
    if (update.confidence !== "high") held.add(update.milestoneId);
    for (const key of ["ownerId", "plannedFinishAt"] as const) {
      if (!update[key]) continue;
      const id = `${update.milestoneId}:${key}`;
      const set = values.get(id) || new Set<string>(); set.add(update[key]!); values.set(id, set);
      if (set.size > 1) held.add(update.milestoneId);
    }
  }
  const automatic: DailySummaryCandidate[] = [];
  for (const update of result.updates) {
    if (update.confidence === "high" && !held.has(update.milestoneId)) automatic.push(update);
    else pending.push({ sourceMessageIds: [update.sourceMessageId], milestoneId: update.milestoneId,
      reason: update.reason || "该节点的信息需要人工复核", proposed: normalizeConfirmationPatch(update) });
  }
  return { automatic, pending };
}

export function makeConfirmation(project: ProjectRecord, candidate: ConfirmationCandidate, messages: ChatMessage[], members: Array<{id: string; name: string}>, now: string): ConfirmationItem | undefined {
  const evidence = messages.filter((m) => m.chatId === project.chatId && candidate.sourceMessageIds.includes(m.id));
  if (!evidence.length || evidence.some(m => !acceptsGroupMessage(project, m.sentAt))) return undefined;
  const milestone = project.milestones.find((m) => m.id === candidate.milestoneId);
  const ids = [...new Set(evidence.map((m) => m.id))].sort();
  return {
    ...candidate, milestoneId: milestone?.id, sourceMessageIds: ids,
    id: `Q${fingerprint(`${bindingKey(project)}:${milestone?.id || "unassigned"}:${ids.join(",")}`).slice(0, 12).toUpperCase()}`,
    projectId: project.id, chatId: project.chatId, binding: bindingKey(project), projectName: project.name,
    milestoneName: milestone?.name, baseline: baselineFromMilestone(milestone),
    evidence: evidence.map(({id,senderName,sentAt,text}) => ({id,senderName,sentAt,text:text.slice(0, 1200)})),
    ownerNames: Object.fromEntries(members.map((m) => [m.id, m.name])),
    status: "pending", revision: 1, createdAt: now, updatedAt: now, history: []
  };
}

export interface ConfirmationCommand { action: "list" | "view" | "confirm" | "edit" | "defer" | "restore" | "capture"; id?: string; revision?: number; text?: string; page?: number; deferred?: boolean }
export function parseConfirmationCommand(text: string): ConfirmationCommand | undefined {
  const match = text.replace(/@_user_\d+/g, " ").trim().match(/^(?:text\s+)?\/待确认(?:\s+(.*))?$/);
  if (!match) return undefined;
  const rest = (match[1] || "").trim();
  if (!rest || /^\d+$/.test(rest)) return { action: "list", page: Math.max(1, Number(rest) || 1) };
  if (/^暂缓列表(?:\s+\d+)?$/.test(rest)) return { action: "list", deferred: true, page: Number(rest.split(/\s+/)[1]) || 1 };
  if (rest === "收录") return { action: "capture" };
  const action = rest.match(/^(查看|确认|修改|暂缓|恢复)\s+(Q[A-F0-9]{12})(?:\s+(.*))?$/i);
  if (!action) throw new Error("指令格式不正确。发送 /帮助 待确认 查看示例。");
  const names = { 查看: "view", 确认: "confirm", 修改: "edit", 暂缓: "defer", 恢复: "restore" } as const;
  const tail = action[3]?.trim();
  const revision = tail?.match(/^v(\d+)$/i)?.[1];
  if (action[1] !== "修改" && tail && !revision) throw new Error("版本号格式为 v1；修改内容请使用 /待确认 修改。");
  return { action: names[action[1] as keyof typeof names], id: action[2].toUpperCase(), revision: revision ? Number(revision) : undefined, text: tail };
}
