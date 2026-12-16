import { createProjectRecord } from "../core/projectFactory.ts";
import type { ProjectCreateInput, ProjectRecord, TableStore, TemplateMilestone } from "../core/types.ts";

export class InMemoryTableStore implements TableStore {
  private readonly templates = new Map<string, TemplateMilestone[]>();
  private readonly projects = new Map<string, ProjectRecord>();
  private readonly chatProjectIndex = new Map<string, string>();

  async getTemplate(templateId: string): Promise<TemplateMilestone[]> {
    const template = this.templates.get(templateId);
    if (!template) throw new Error(`Template not found: ${templateId}`);
    return structuredClone(template);
  }

  async saveTemplate(templateId: string, milestones: TemplateMilestone[]): Promise<void> {
    this.templates.set(templateId, structuredClone(milestones));
  }

  async createProjectFromTemplate(input: ProjectCreateInput): Promise<ProjectRecord> {
    const template = await this.getTemplate(input.templateId);
    const previousProjectId = this.chatProjectIndex.get(input.chatId);
    const previousProject = previousProjectId ? this.projects.get(previousProjectId) : undefined;
    if (previousProject) {
      previousProject.active = false;
      this.projects.set(previousProject.id, structuredClone(previousProject));
    }
    const project = createProjectRecord(input, template);
    this.projects.set(project.id, structuredClone(project));
    this.chatProjectIndex.set(project.chatId, project.id);
    return structuredClone(project);
  }

  async getProject(projectId: string): Promise<ProjectRecord | undefined> {
    const project = this.projects.get(projectId);
    return project ? structuredClone(project) : undefined;
  }

  async getProjectByChatId(chatId: string): Promise<ProjectRecord | undefined> {
    const projectId = this.chatProjectIndex.get(chatId);
    return projectId ? this.getProject(projectId) : undefined;
  }

  async listActiveProjects(): Promise<ProjectRecord[]> {
    return [...new Set(this.chatProjectIndex.values())]
      .map((projectId) => this.projects.get(projectId))
      .filter((project): project is ProjectRecord => Boolean(project?.active))
      .map((project) => structuredClone(project));
  }

  async updateProject(project: ProjectRecord): Promise<void> {
    const boundId = this.chatProjectIndex.get(project.chatId);
    if (project.active && boundId !== project.id && (boundId || this.projects.has(project.id))) {
      throw new Error("项目绑定已变化，不能用旧记录覆盖当前项目。");
    }
    this.projects.set(project.id, structuredClone(project));
    if (project.active) {
      this.chatProjectIndex.set(project.chatId, project.id);
    } else if (this.chatProjectIndex.get(project.chatId) === project.id) {
      this.chatProjectIndex.delete(project.chatId);
    }
  }
}
