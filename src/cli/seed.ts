import type { TableStore, TemplateMilestone } from "../core/types.ts";

export const DEFAULT_TEMPLATE_ID = "default-project-template";

export const DEFAULT_TEMPLATE: TemplateMilestone[] = [
  {
    id: "kickoff",
    name: "启动会",
    ownerId: "u_zhang",
    plannedFinishAt: "2026-07-08",
    dependencyIds: [],
    notes: "项目启动与范围确认"
  },
  {
    id: "proposal",
    name: "方案定稿",
    ownerId: "u_li",
    plannedFinishAt: "2026-07-10",
    dependencyIds: ["kickoff"],
    notes: "输出最终执行方案"
  },
  {
    id: "briefing",
    name: "宣讲会",
    ownerId: "u_wang",
    plannedFinishAt: "2026-07-13",
    dependencyIds: ["proposal"],
    notes: "完成项目宣讲"
  }
];

export async function ensureDemoProject(store: TableStore) {
  await store.saveTemplate(DEFAULT_TEMPLATE_ID, DEFAULT_TEMPLATE);
  const existing = await store.getProjectByChatId("chat_demo");
  if (existing) return existing;

  return store.createProjectFromTemplate({
    templateId: DEFAULT_TEMPLATE_ID,
    projectName: "飞书项目进度管理 Agent 试点",
    chatId: "chat_demo",
    ownerId: "u_pm"
  });
}
