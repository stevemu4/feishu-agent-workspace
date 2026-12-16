import type { ProjectRecord } from "./types.ts";

export function isCollaborationGroup(project: ProjectRecord | undefined): boolean {
  return Boolean(project?.collaboration);
}

export function isGroupMonitoringEnabled(project: ProjectRecord | undefined): project is ProjectRecord {
  return Boolean(project?.active && (!project.collaboration || project.collaboration.enabled));
}

export function acceptsGroupMessage(project: ProjectRecord | undefined, sentAt: string): boolean {
  if (!isGroupMonitoringEnabled(project)) return false;
  const since = project.collaboration?.enabledAt || project.boundAt;
  return !since || Date.parse(sentAt) >= Date.parse(since);
}

export function assertTableProject(project: ProjectRecord): void {
  if (isCollaborationGroup(project)) throw new Error("当前群为仅群协作模式，不读取或修改项目表。请在项目大群管理表格。");
}
