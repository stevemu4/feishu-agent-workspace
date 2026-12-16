import { differenceInCalendarDays, hoursBetween, parseDateOnly } from "./dates.ts";
import { validConfirmationDate } from "./confirmation.ts";
import { isCollaborationGroup } from "./groupCollaboration.ts";
import type { GroupNotifier, MilestoneRecord, ProjectRecord, ReminderEvent, ReminderPolicy, ReminderReason, TableStore } from "./types.ts";

export const DEFAULT_REMINDER_POLICY: ReminderPolicy = {
  dueSoonDays: 2,
  escalationThreshold: 3,
  minReminderIntervalHours: 12
};

export class ReminderScanner {
  private readonly tableStore: TableStore;
  private readonly notifier: GroupNotifier;
  private readonly policy: ReminderPolicy;
  private readonly activeScans = new Map<string, Promise<ReminderEvent[]>>();

  constructor(
    tableStore: TableStore,
    notifier: GroupNotifier,
    policy: ReminderPolicy = DEFAULT_REMINDER_POLICY
  ) {
    this.tableStore = tableStore;
    this.notifier = notifier;
    this.policy = policy;
  }

  async scan(options: { chatId?: string } = {}, clock: () => Date = () => new Date()): Promise<ReminderEvent[]> {
    const scanKey = options.chatId || "all-projects";
    const activeScan = this.activeScans.get(scanKey);
    if (activeScan) return activeScan;
    const scan = this.performScan(options, clock);
    this.activeScans.set(scanKey, scan);
    try {
      return await scan;
    } finally {
      if (this.activeScans.get(scanKey) === scan) this.activeScans.delete(scanKey);
    }
  }

  private async performScan(options: { chatId?: string }, clock: () => Date): Promise<ReminderEvent[]> {
    const projects = (await this.tableStore.listActiveProjects())
      .filter((project) => !options.chatId || project.chatId === options.chatId);
    const events: ReminderEvent[] = [];

    for (const project of projects) {
      if (isCollaborationGroup(project) || project.consoleRemindersPaused) continue;
      let changed = false;
      for (const milestone of project.milestones) {
        const now = clock();
        if (isMilestoneFinished(milestone) || milestone.reminderSkipReason ||
            !validConfirmationDate(milestone.plannedFinishAt) || milestone.plannedFinishAt.startsWith("2099")) continue;
        if (restoreResolvedBlock(project, milestone, now)) changed = true;
        const reason = pickReminderReason(project, milestone, now, this.policy);
        if (!reason) continue;
        if (recentlyReminded(milestone, now, this.policy.minReminderIntervalHours)) continue;
        const target = reminderTarget(project, milestone);
        if (!target) continue;

        if (reason === "blocked" && milestone.status !== "已阻塞") {
          milestone.statusBeforeBlocked = milestone.status;
          milestone.status = "已阻塞";
          milestone.recentUpdateSource = "系统扫描: 前置依赖节点尚未完成";
          milestone.recentUpdatedAt = now.toISOString();
        }

        const event = buildReminderEvent(project, milestone, target, reason, this.policy);
        await this.notifier.sendGroupMessage(event.chatId, event.message, mentionTargets(event));
        milestone.reminderCount += 1;
        milestone.lastReminderAt = clock().toISOString();
        changed = true;
        // Persist each successful delivery before attempting another milestone.
        await this.tableStore.updateProject(project);
        changed = false;
        console.log(JSON.stringify({ status: "milestone_reminder_delivered", projectId: project.id, milestoneId: milestone.id, reason, sentAt: milestone.lastReminderAt }));
        events.push(event);
      }

      if (changed) await this.tableStore.updateProject(project);
    }

    return events;
  }
}

function pickReminderReason(
  project: ProjectRecord,
  milestone: MilestoneRecord,
  now: Date,
  policy: ReminderPolicy
): ReminderReason | undefined {
  const daysUntilDeadline = differenceInCalendarDays(parseDateOnly(milestone.plannedFinishAt), now);
  if (
    hasUnfinishedDependencies(project, milestone) &&
    (milestone.status !== "未开始" || daysUntilDeadline <= policy.dueSoonDays)
  ) {
    return "blocked";
  }
  if (daysUntilDeadline < 0) return "overdue";
  if (daysUntilDeadline <= policy.dueSoonDays) return "due_soon";

  return undefined;
}

function restoreResolvedBlock(project: ProjectRecord, milestone: MilestoneRecord, now: Date): boolean {
  if (
    milestone.status !== "已阻塞" ||
    !milestone.statusBeforeBlocked ||
    hasUnfinishedDependencies(project, milestone)
  ) {
    return false;
  }
  milestone.status = milestone.statusBeforeBlocked;
  milestone.statusBeforeBlocked = undefined;
  milestone.recentUpdateSource = "系统扫描: 前置依赖已完成，解除阻塞";
  milestone.recentUpdatedAt = now.toISOString();
  return true;
}

function hasUnfinishedDependencies(project: ProjectRecord, milestone: MilestoneRecord): boolean {
  return milestone.dependencyIds.some((dependencyId) => {
    const dependency = project.milestones.find((item) => item.id === dependencyId);
    return dependency && !dependency.reminderSkipReason ? !isMilestoneFinished(dependency) : false;
  });
}

function isMilestoneFinished(milestone: MilestoneRecord): boolean {
  return milestone.status === "已完成" || Boolean(milestone.actualFinishAt);
}

function recentlyReminded(milestone: MilestoneRecord, now: Date, minHours: number): boolean {
  if (!milestone.lastReminderAt) return false;
  return hoursBetween(now, new Date(milestone.lastReminderAt)) < minHours;
}

function buildReminderEvent(
  project: ProjectRecord,
  milestone: MilestoneRecord,
  ownerId: string,
  reason: ReminderReason,
  policy: ReminderPolicy
): ReminderEvent {
  const escalatedTo =
    milestone.reminderCount >= policy.escalationThreshold && project.ownerId !== ownerId
      ? project.ownerId
      : undefined;
  const reasonText = {
    due_soon: "即将到期",
    overdue: "已逾期",
    blocked: "依赖未完成，当前被阻塞"
  }[reason];
  const actionText = {
    due_soon: "请同步当前进展；如有风险请说明卡点并更新理论日期。",
    overdue: "请确认实际完成日期；如尚未完成请更新理论日期并说明原因。",
    blocked: "请确认是否需要协调前置节点负责人，或补充当前卡点。"
  }[reason];
  const escalationText = escalatedTo ? "\n已升级同步项目负责人协助推进。" : "";

  return {
    projectId: project.id,
    chatId: project.chatId,
    milestoneId: milestone.id,
    ownerId,
    reason,
    escalatedTo,
    message:
      `节点「${milestone.name}」${reasonText}。\n` +
      `理论日期：${milestone.plannedFinishAt}\n` +
      `当前状态：${milestone.status}\n` +
      `需要动作：${actionText}` +
      escalationText
  };
}

function reminderTarget(project: ProjectRecord, milestone: MilestoneRecord): string | undefined {
  if (milestone.ownerId && milestone.ownerId !== "unknown_owner") return milestone.ownerId;
  if (project.ownerId && project.ownerId !== "unknown_owner") return project.ownerId;
  return undefined;
}

function mentionTargets(event: ReminderEvent): string[] {
  return event.escalatedTo ? [event.ownerId, event.escalatedTo] : [event.ownerId];
}

export function formatManualReminderResult(project: ProjectRecord | undefined, sent: number, targetName?: string): string {
  const target = targetName ? `「${targetName}」` : "当前项目";
  if (!project?.active) return `${target}没有有效绑定，请核对项目状态。`;
  if (project.consoleRemindersPaused && !sent) return `${target}已暂停提醒，本次未发送催办。`;
  const reasons = new Map<string, number>();
  for (const node of project.milestones) {
    if (isMilestoneFinished(node) && !node.reminderSkipReason) continue;
    const reason = node.reminderSkipReason ||
      (!node.ownerId || node.ownerId === "unknown_owner" ? "无唯一负责人" :
        !validConfirmationDate(node.plannedFinishAt) || node.plannedFinishAt.startsWith("2099") ? "无有效理论日期" : undefined);
    if (reason) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  const summary = sent ? `已扫描${target}，已在对应项目群发送 ${sent} 条催办。` : `已扫描${target}，本次未发送催办。`;
  if (reasons.size) {
    const details = [...reasons].map(([reason, count]) => `${count} 个节点（${reason}）`).join("，");
    return `${summary}已跳过以下情况。\n${details}。请核对项目表。`;
  }
  return sent ? summary : summary + "其余节点未达到提醒条件或仍在提醒间隔内。";
}
