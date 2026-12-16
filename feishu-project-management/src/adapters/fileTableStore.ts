import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createProjectRecord } from "../core/projectFactory.ts";
import type { ProjectCreateInput, ProjectRecord, TableStore, TemplateMilestone } from "../core/types.ts";

interface StoreFile {
  templates: Record<string, TemplateMilestone[]>;
  projects: Record<string, ProjectRecord>;
  chatProjectIndex: Record<string, string>;
}

const EMPTY_STORE: StoreFile = {
  templates: {},
  projects: {},
  chatProjectIndex: {}
};

export class FileTableStore implements TableStore {
  private readonly filePath: string;
  private operationQueue: Promise<void> = Promise.resolve();

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  async getTemplate(templateId: string): Promise<TemplateMilestone[]> {
    return this.runExclusive(async () => {
      const store = await this.read();
      const template = store.templates[templateId];
      if (!template) throw new Error(`Template not found: ${templateId}`);
      return structuredClone(template);
    });
  }

  async saveTemplate(templateId: string, milestones: TemplateMilestone[]): Promise<void> {
    await this.runExclusive(async () => {
      const store = await this.read();
      store.templates[templateId] = structuredClone(milestones);
      await this.write(store);
    });
  }

  async createProjectFromTemplate(input: ProjectCreateInput): Promise<ProjectRecord> {
    return this.runExclusive(async () => {
      const store = await this.read();
      const template = store.templates[input.templateId];
      if (!template) throw new Error(`Template not found: ${input.templateId}`);
      const previousProjectId = store.chatProjectIndex[input.chatId];
      const previousProject = previousProjectId ? store.projects[previousProjectId] : undefined;
      if (previousProject) previousProject.active = false;
      const project = createProjectRecord(input, template);
      store.projects[project.id] = structuredClone(project);
      store.chatProjectIndex[project.chatId] = project.id;
      await this.write(store);
      return structuredClone(project);
    });
  }

  async getProject(projectId: string): Promise<ProjectRecord | undefined> {
    return this.runExclusive(async () => {
      const store = await this.read();
      const project = store.projects[projectId];
      return project ? structuredClone(project) : undefined;
    });
  }

  async getProjectByChatId(chatId: string): Promise<ProjectRecord | undefined> {
    return this.runExclusive(async () => {
      const store = await this.read();
      const projectId = store.chatProjectIndex[chatId];
      const project = projectId ? store.projects[projectId] : undefined;
      return project ? structuredClone(project) : undefined;
    });
  }

  async hasClosedProject(chatId: string): Promise<boolean> {
    return this.runExclusive(async () => Object.values((await this.read()).projects).some(p => p.chatId === chatId && !!p.closure));
  }

  async listActiveProjects(): Promise<ProjectRecord[]> {
    return this.runExclusive(async () => {
      const store = await this.read();
      return [...new Set(Object.values(store.chatProjectIndex))]
        .map((projectId) => store.projects[projectId])
        .filter((project): project is ProjectRecord => Boolean(project?.active))
        .map((project) => structuredClone(project));
    });
  }

  async updateProject(project: ProjectRecord): Promise<void> {
    await this.runExclusive(async () => {
      const store = await this.read();
      if (store.projects[project.id]?.closure) throw new Error("该项目已结项，请重新查看项目管理。");
      if (project.closure && (project.active || store.chatProjectIndex[project.chatId] !== project.id)) throw new Error("项目绑定已变化。");
      const boundId = store.chatProjectIndex[project.chatId];
      if (project.active && boundId !== project.id && (boundId || store.projects[project.id])) {
        throw new Error("项目绑定已变化，不能用旧记录覆盖当前项目。");
      }
      store.projects[project.id] = structuredClone(project);
      if (project.active) {
        store.chatProjectIndex[project.chatId] = project.id;
      } else if (store.chatProjectIndex[project.chatId] === project.id) {
        delete store.chatProjectIndex[project.chatId];
      }
      await this.write(store);
    });
  }

  private async read(): Promise<StoreFile> {
    try {
      const text = await readFile(this.filePath, "utf8");
      const data = JSON.parse(text) as StoreFile;
      for (const project of Object.values(data.projects)) {
        if (!project.collaboration && !project.boundAt && project.createdAt) {
          // A legacy table has no recorded rebind timestamp. Creation is the earliest safe cutoff.
          project.boundAt = project.createdAt;
        }
      }
      return data;
    } catch (error) {
      const nodeError = error as NodeJS.ErrnoException;
      if (nodeError.code === "ENOENT") return structuredClone(EMPTY_STORE);
      throw error;
    }
  }

  private async write(store: StoreFile): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      await writeFile(temporaryPath, `${JSON.stringify(store, null, 2)}\n`, "utf8");
      await rename(temporaryPath, this.filePath);
    } catch (error) {
      await unlink(temporaryPath).catch(() => undefined);
      throw error;
    }
  }

  private runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationQueue.then(operation, operation);
    this.operationQueue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }
}
