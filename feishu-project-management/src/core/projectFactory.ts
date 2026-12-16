import type { ProjectCreateInput, ProjectRecord, TemplateMilestone } from "./types.ts";

export function createProjectRecord(input: ProjectCreateInput, template: TemplateMilestone[]): ProjectRecord {
  const now = new Date().toISOString();
  return {
    id: `project_${crypto.randomUUID()}`,
    name: input.projectName,
    chatId: input.chatId,
    groupName: input.groupName,
    ownerId: input.ownerId,
    createdAt: now,
    active: true,
    boundAt: input.boundAt,
    external: input.external,
    milestones: template.map((item) => ({
      ...item,
      status: "未开始",
      reminderCount: 0
    }))
  };
}
