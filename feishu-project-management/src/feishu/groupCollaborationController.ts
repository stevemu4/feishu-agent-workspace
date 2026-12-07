import { acceptsGroupMessage, isCollaborationGroup, isGroupMonitoringEnabled } from "../core/groupCollaboration.ts";
import { withProjectMutation } from "../core/projectMutationQueue.ts";
import type { ChatMessage, ProjectRecord, TableStore } from "../core/types.ts";
import { canManageProjectInGroup, canOperateProject, resolveTargetProject, type GroupAuthority } from "./privateReminder.ts";

export function parseGroupCollaborationCommand(text: string): { action: string; target?: string } | undefined {
  const normalized = text.trim().replace(/^text\s+/, "");
  const match = normalized.match(/^\/群协作(?:\s+(开启|关闭|状态|关联|取消关联)(?:\s+(.+))?)?$/);
  // Malformed explicit commands must show deterministic help, never invented model prerequisites.
  if (!match) return /^\/群协作(?:\s|$)/.test(normalized) ? { action: "help" } : undefined;
  return { action: match[1] || "help", ...(match[2] ? { target: match[2].trim() } : {}) };
}

interface Dependencies {
  store: TableStore;
  operators: Set<string>;
  group(chatId: string): Promise<GroupAuthority & { name?: string }>;
  reply(chatId: string, text: string): Promise<void>;
  help(project?: ProjectRecord): string;
  clock?: () => Date;
}

export class GroupCollaborationController {
  private readonly deps: Dependencies;
  constructor(deps: Dependencies) { this.deps = deps; }

  async handleText(message: ChatMessage, direct: boolean): Promise<boolean> {
    const command = parseGroupCollaborationCommand(message.text);
    if (!command) return false;
    if (direct) {
      await this.deps.reply(message.chatId, "请在目标群发送 /群协作 开启，由群主、群管理员或机器人管理员开启。开启后可回到私聊 /项目管理 统一管理和催办。");
      return true;
    }
    // Share the group lock with project creation, so registration cannot race a new table mapping.
    const response = await withProjectMutation(`group:${message.chatId}`, async () => {
      const project = await this.deps.store.getProjectByChatId(message.chatId);
      if (command.action === "help" || command.action === "状态") return this.deps.help(project);
      const group = await this.deps.group(message.chatId).catch(() => undefined);
      if (!canManageProjectInGroup(project, message.senderId, this.deps.operators, group)) {
        return "只有本群负责人、群主、群管理员或机器人管理员可以开启、关闭或关联群协作。";
      }
      const mutate = async () => {
        const current = await this.deps.store.getProjectByChatId(message.chatId);
        if (current && !isCollaborationGroup(current)) return "当前群已使用项目表模式，保留现有项目和表格。请在不需要改表的子群发送 /群协作 开启。";
        if (command.action === "开启") {
          if (isGroupMonitoringEnabled(current)) return "本群的仅群协作已开启，无需重复开启；发送 /群协作 状态 查看。";
          const now = (this.deps.clock?.() || new Date()).toISOString();
          const record: ProjectRecord = current || {
            id: `collaboration_${crypto.randomUUID()}`, name: group?.name || "群协作",
            groupName: group?.name, chatId: message.chatId, ownerId: message.senderId,
            createdAt: now, active: true, milestones: []
          };
          record.collaboration = { ...record.collaboration, enabled: true, enabledAt: now };
          await this.deps.store.updateProject(record);
          return "已开启仅群协作，从现在开始归档本群消息。\n" + this.deps.help(record);
        }
        if (!current?.collaboration) return "本群尚未开启群协作，请先发送 /群协作 开启。";
        if (command.action === "关闭") {
          current.collaboration.enabled = false;
          await this.deps.store.updateProject(current);
          return "已关闭本群协作：停止归档、日报和催办。已有记录保留；重新开启后只处理重新开启以来的消息和 @ 等待。";
        }
        if (command.action === "取消关联") {
          delete current.collaboration.parentProjectId;
          await this.deps.store.updateProject(current);
          return "已取消项目关联，本群协作开关保持不变。";
        }
        if (!command.target) return "请填写完整项目名：/群协作 关联 项目名称。你需要同时有权管理本群和目标项目。";
        const eligible = (await this.deps.store.listActiveProjects()).filter(p =>
          !isCollaborationGroup(p) && p.id !== current.id && canOperateProject(p, message.senderId, this.deps.operators));
        const resolved = resolveTargetProject(eligible, command.target);
        if (resolved.kind !== "matched") return "未找到唯一且你有权管理的项目，请私聊 /项目管理 核对完整项目名。";
        current.collaboration.parentProjectId = resolved.project.id;
        await this.deps.store.updateProject(current);
        return "已关联所属项目。关联仅用于管理归属；本群消息独立总结，不汇入其他群，也不会修改关联项目的表格。";
      };
      return project ? withProjectMutation(project.id, mutate) : mutate();
    });
    await this.deps.reply(message.chatId, response);
    return true;
  }
}

// Used both on normal events and history backfill. Enabling never silently imports older messages.
export function filterCollaborationMessages(project: ProjectRecord, messages: ChatMessage[]): ChatMessage[] {
  return messages.filter(message => message.chatId === project.chatId && acceptsGroupMessage(project, message.sentAt));
}
