import type { ProjectRecord } from "../core/types.ts";
import { isCollaborationGroup, isGroupMonitoringEnabled } from "../core/groupCollaboration.ts";

export interface ProjectTemplateContext {
  title?: string;
  tableName?: string;
  source?: string;
}

export function isProjectContextQuestion(text: string): boolean {
  return (
    /(?:这些?|\d+个)节点.{0,10}(?:哪个|什么|哪张).{0,5}(?:表|项目)/.test(text) ||
    /(?:哪个|什么|哪张).{0,5}(?:表|项目).{0,10}(?:这些?|\d+个)节点/.test(text) ||
    /(?:当前群|现在|目前).{0,8}(?:绑定|关联|对应).{0,5}(?:哪个|什么|哪张)?(?:项目|项目表|进度表|多维表格)/.test(text) ||
    /(?:项目表|进度表|这些节点).{0,8}(?:来源|链接|地址|从哪)/.test(text)
  );
}

export function formatProjectContext(
  project: ProjectRecord | undefined,
  template: ProjectTemplateContext = {}
): string {
  if (!project) return "当前群还没有绑定项目或项目表。";
  if (isCollaborationGroup(project)) return `当前群为仅群协作模式，${isGroupMonitoringEnabled(project) ? "已开启" : "已关闭"}，不绑定项目表或进度节点。发送 /群协作 状态 查看归档、日报和提醒功能。`;

  const unfinished = project.milestones.filter((item) => item.status !== "已完成");
  const missingOwner = unfinished.filter((item) => !item.ownerId || item.ownerId === "unknown_owner").length;
  const missingDeadline = unfinished.filter((item) => !item.plannedFinishAt || item.plannedFinishAt.startsWith("2099")).length;
  const sample = project.milestones.slice(0, 6).map((item) => item.name).join("、");
  const table = template.tableName ? `，数据表是「${template.tableName}」` : "";
  const source = template.title ? `，由模板「${template.title}」复制生成` : "";
  const link = project.external?.bitableUrl ? `\n当前项目表：${project.external.bitableUrl}` : "";

  return (
    `我说的 ${project.milestones.length} 个节点，来自当前群绑定的项目「${project.name}」${table}${source}。\n` +
    `节点示例：${sample || "暂无"}。\n` +
    `当前数据情况：${missingOwner} 个未完成节点没有负责人，${missingDeadline} 个未完成节点没有真实计划时间。` +
    link
  );
}

export function buildModelProjectContext(
  project: ProjectRecord | undefined,
  template: ProjectTemplateContext = {}
): string {
  if (!project) return "当前群没有绑定项目。";
  if (isCollaborationGroup(project)) return formatProjectContext(project);
  const statusCounts = new Map<string, number>();
  for (const milestone of project.milestones) {
    statusCounts.set(milestone.status, (statusCounts.get(milestone.status) || 0) + 1);
  }
  const missingOwner = project.milestones.filter((item) => !item.ownerId || item.ownerId === "unknown_owner").length;
  const missingDeadline = project.milestones.filter((item) => !item.plannedFinishAt || item.plannedFinishAt.startsWith("2099")).length;
  const sample = project.milestones.slice(0, 12).map((item) => item.name).join("、");
  return [
    `当前群绑定项目：${project.name}`,
    `项目表链接：${project.external?.bitableUrl || "未绑定飞书项目表"}`,
    `模板：${template.title || "未记录"}`,
    `模板数据表：${template.tableName || "未记录"}`,
    `节点数：${project.milestones.length}`,
    `状态统计：${[...statusCounts].map(([status, count]) => `${status}${count}`).join("、") || "暂无"}`,
    `缺负责人：${missingOwner}`,
    `缺真实计划时间：${missingDeadline}`,
    `节点示例：${sample || "暂无"}`,
    "机器人具备读取当前项目记录、在当前群发送消息并 @ 负责人的能力。不要声称无法访问飞书或没有发消息权限；若数据缺失，应准确说明缺失字段。"
  ].join("\n");
}
