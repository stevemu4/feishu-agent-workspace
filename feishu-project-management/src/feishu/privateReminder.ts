import type { ProjectRecord } from "../core/types.ts";
import { isCollaborationGroup, isGroupMonitoringEnabled } from "../core/groupCollaboration.ts";

export interface PrivateReminderCommand {
  target: string;
  personName?: string;
  task?: string;
}

export interface PrivateProjectTableBindCommand {
  target: string;
  source: string;
}

export function parsePrivateProjectTableBindCommand(
  text: string,
  referencedSource?: string
): PrivateProjectTableBindCommand | undefined {
  const source = text.match(/https?:\/\/[^\s，。！？]+/)?.[0] || referencedSource;
  if (!source) return undefined;

  const normalized = text
    .replace(source, " ")
    .replace(/[“”"'《》【】]/g, "")
    .replace(/[，,：:]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const patterns = [
    /(?:请)?(?:把)?(?:重新)?绑定\s+(.+?(?:项目群|群聊|群))\s*(?:的)?项目表(?:\s|$)/,
    /^(?:请)?(?:把)?(?:重新)?绑定\s+(.+?)\s*(?:的)?项目表$/,
    /^(?:请)?\/?(?:重新)?绑定项目表\s+(.+)$/,
    /^(?:请)?(?:把)?项目表\s*(?:绑定|关联)(?:到|至)\s*(.+)$/
  ];
  for (const pattern of patterns) {
    const target = normalized.match(pattern)?.[1]?.trim();
    if (target) return { target, source };
  }
  return undefined;
}

export function parsePrivateReminderCommand(text: string): PrivateReminderCommand | undefined {
  const normalized = text.replace(/[“”"'《》【】]/g, "").replace(/\s+/g, " ").trim();
  const targeted = normalized.match(
    /(?:去|到|在)\s*(.+?)(?:项目群|群聊|群)\s*(?:里)?\s*催\s*(.+?)\s*(?:叫|让|去|做|完成)\s*(.+)$/
  );
  if (targeted?.[1] && targeted[2] && targeted[3]) {
    return {
      target: targeted[1].trim(),
      personName: targeted[2].replace(/^一下/, "").replace(/[，,：:\s]+$/g, "").trim(),
      task: targeted[3].replace(/^(?:他|她|对方)\s*/, "").trim()
    };
  }
  const targetedWithoutTask = normalized.match(
    /(?:去|到|在)\s*(.+?)(?:项目群|群聊|群)\s*(?:里)?\s*催\s*([^，,。！？?\s]{2,12})$/
  );
  if (targetedWithoutTask?.[1] && targetedWithoutTask[2] && targetedWithoutTask[2] !== "人") {
    return {
      target: targetedWithoutTask[1].trim(),
      personName: targetedWithoutTask[2].trim()
    };
  }
  const patterns = [
    /(?:去|到|在)\s*(.+?)(?:项目群|群聊|群|项目)\s*(?:里)?\s*(?:去)?(?:催人|催办|提醒负责人|检查进度|扫描进度|追一下进度)/,
    /(?:催一下|催办|检查|扫描)\s*(.+?)(?:项目群|群聊|群|项目)(?:的进度)?$/
  ];
  for (const pattern of patterns) {
    const target = normalized.match(pattern)?.[1]?.trim();
    if (target) return { target };
  }
  return undefined;
}

export function isListProjectGroupsCommand(text: string): boolean {
  return /(?:列出|显示|查看|有哪些|我能管理哪些).{0,8}(?:项目群|项目列表|群列表)|(?:项目群|项目)列表/.test(text);
}

export type ProjectResolution =
  | { kind: "matched"; project: ProjectRecord }
  | { kind: "ambiguous"; projects: ProjectRecord[] }
  | { kind: "not_found" };

export interface BindableGroup {
  chatId: string;
  name?: string;
  ownerId?: string;
}

export type GroupResolution =
  | { kind: "matched"; group: BindableGroup }
  | { kind: "ambiguous"; groups: BindableGroup[] }
  | { kind: "not_found" };

export function resolveTargetProject(projects: ProjectRecord[], target: string): ProjectResolution {
  const needle = normalizeTarget(target);
  if (!needle) return { kind: "not_found" };

  const exact = projects.filter((project) =>
    [project.groupName, project.name].some((value) => normalizeTarget(value || "") === needle)
  );
  if (exact.length === 1) return { kind: "matched", project: exact[0] };
  if (exact.length > 1) return { kind: "ambiguous", projects: exact };

  const partial = projects.filter((project) =>
    [project.groupName, project.name].some((value) => {
      const candidate = normalizeTarget(value || "");
      return candidate.includes(needle) || needle.includes(candidate);
    })
  );
  if (partial.length === 1) return { kind: "matched", project: partial[0] };
  if (partial.length > 1) return { kind: "ambiguous", projects: partial };
  return { kind: "not_found" };
}

export function resolveTargetGroup(groups: BindableGroup[], target: string): GroupResolution {
  const needle = normalizeTarget(target);
  if (!needle) return { kind: "not_found" };

  const exact = groups.filter((group) => normalizeTarget(group.name || "") === needle);
  if (exact.length === 1) return { kind: "matched", group: exact[0] };
  if (exact.length > 1) return { kind: "ambiguous", groups: exact };

  const partial = groups.filter((group) => {
    const candidate = normalizeTarget(group.name || "");
    return candidate && (candidate.includes(needle) || needle.includes(candidate));
  });
  if (partial.length === 1) return { kind: "matched", group: partial[0] };
  if (partial.length > 1) return { kind: "ambiguous", groups: partial };
  return { kind: "not_found" };
}

export function canOperateProject(project: ProjectRecord, senderId: string, operators: Set<string>): boolean {
  return project.ownerId === senderId || operators.has(senderId);
}

export interface GroupAuthority {
  ownerId?: string;
  managerIds?: string[];
}

// Group-side management commands (create/rebind/claim owner) must use the same
// authority as the private console, otherwise any member can claim ownership
// and then pass every private-chat check.
export function canManageProjectInGroup(
  project: ProjectRecord | undefined,
  senderId: string,
  operators: Set<string>,
  group?: GroupAuthority
): boolean {
  if (!senderId) return false;
  if (operators.has(senderId)) return true;
  if (project && project.ownerId && project.ownerId !== "unknown_owner" && project.ownerId === senderId) return true;
  return Boolean(group && (group.ownerId === senderId || group.managerIds?.includes(senderId)));
}

export function formatProjectChoices(projects: ProjectRecord[]): string {
  if (!projects.length) return "你目前没有可从私聊操作的项目群。";
  const lines = projects.map((project) =>
    `- ${project.groupName || "群名未记录"}｜${isCollaborationGroup(project) ? `仅群协作（${isGroupMonitoringEnabled(project) ? "已开启" : "已关闭"}）` : `项目：${project.name}｜节点 ${project.milestones.length}`}`
  );
  return `你可以私聊指定以下项目群：\n${lines.join("\n")}\n例如：去 AI测试群 催人；去 AI测试群 催郭乐，让他跟进设计；绑定 AI测试群 项目表 <飞书多维表格链接>`;
}

function normalizeTarget(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s·•_—-]/g, "")
    .replace(/(?:项目群|群聊|群|项目)$/g, "")
    .trim();
}
