import type { ChatMessage, ExtractionResult, GroupNotifier, MessageContext, ProjectRecord, TableStore } from "./types.ts";
import { extractProgressUpdate } from "./extractor.ts";

export type ProgressExtractor = (
  project: ProjectRecord,
  message: ChatMessage,
  context: MessageContext
) => ExtractionResult | Promise<ExtractionResult>;

export class MessageProcessor {
  private readonly tableStore: TableStore;
  private readonly notifier?: GroupNotifier;
  private readonly extractor: ProgressExtractor;
  private readonly projectUpdateQueues = new Map<string, Promise<unknown>>();

  constructor(
    tableStore: TableStore,
    notifier?: GroupNotifier,
    extractor: ProgressExtractor = extractProgressUpdate
  ) {
    this.tableStore = tableStore;
    this.notifier = notifier;
    this.extractor = extractor;
  }

  async process(message: ChatMessage, context: MessageContext = {}) {
    const project = await this.tableStore.getProjectByChatId(message.chatId);
    if (!project) {
      return { handled: false, reason: "chat_not_mapped" };
    }

    const extraction = await this.extractor(project, message, context);
    return this.applyExtraction(message, extraction);
  }

  async applyExtraction(
    message: ChatMessage,
    extraction: ExtractionResult,
    options: { notifyStatusChange?: boolean } = {}
  ) {
    const previous = this.projectUpdateQueues.get(message.chatId) || Promise.resolve();
    const task = previous
      .catch(() => undefined)
      .then(() => this.applyExtractionUnlocked(message, extraction, options));
    this.projectUpdateQueues.set(message.chatId, task);
    try {
      return await task;
    } finally {
      if (this.projectUpdateQueues.get(message.chatId) === task) {
        this.projectUpdateQueues.delete(message.chatId);
      }
    }
  }

  private async applyExtractionUnlocked(
    message: ChatMessage,
    extraction: ExtractionResult,
    options: { notifyStatusChange?: boolean }
  ) {
    const project = await this.tableStore.getProjectByChatId(message.chatId);
    if (!project) {
      return { handled: false, reason: "chat_not_mapped", extraction };
    }
    if (!extraction.relevant || !extraction.milestoneId) {
      return { handled: false, reason: extraction.reason, extraction };
    }

    const milestone = project.milestones.find((item) => item.id === extraction.milestoneId);
    if (!milestone) {
      return { handled: false, reason: "milestone_not_found", extraction };
    }

    const source = `${message.id}: ${message.text}`;
    if (milestone.recentUpdateSource === source) {
      return { handled: false, reason: "duplicate_message", extraction };
    }
    if (milestone.recentUpdatedAt && milestone.recentUpdatedAt > message.sentAt) {
      return { handled: false, reason: "stale_message", extraction };
    }

    const previousStatus = milestone.status;
    if (extraction.ownerId) {
      milestone.ownerId = extraction.ownerId;
    } else if (isUnknownOwner(milestone.ownerId) && message.senderId && extraction.confidence === "high") {
      milestone.ownerId = message.senderId;
    }
    if (extraction.status) milestone.status = extraction.status;
    if (extraction.plannedFinishAt) milestone.plannedFinishAt = extraction.plannedFinishAt;
    if (extraction.note) milestone.notes = appendNote(milestone.notes, extraction.note);
    milestone.recentUpdateSource = source;
    milestone.recentUpdatedAt = message.sentAt;
    updateActualDates(milestone, previousStatus, message.sentAt);

    if (previousStatus !== milestone.status) {
      milestone.reminderCount = 0;
      milestone.lastReminderAt = undefined;
    }

    await this.tableStore.updateProject(project);

    if (this.notifier && options.notifyStatusChange !== false && previousStatus !== milestone.status) {
      await this.notifier.sendGroupMessage(
        message.chatId,
        `已记录「${milestone.name}」状态：${previousStatus} -> ${milestone.status}`,
        [message.senderId]
      );
    }

    return { handled: true, projectId: project.id, milestoneId: milestone.id, extraction };
  }
}

function appendNote(previous: string | undefined, note: string): string {
  if (!previous) return note;
  if (previous.includes(note)) return previous;
  return `${previous}\n${note}`;
}

function isUnknownOwner(ownerId: string): boolean {
  return !ownerId || ownerId === "unknown_owner";
}

function updateActualDates(
  milestone: ProjectRecord["milestones"][number],
  previousStatus: ProjectRecord["milestones"][number]["status"],
  updatedAt: string
): void {
  if (
    !milestone.actualStartAt &&
    milestone.status !== "未开始" &&
    milestone.status !== "已阻塞"
  ) {
    milestone.actualStartAt = updatedAt;
  }
  if (milestone.status === "已完成") {
    milestone.actualFinishAt = updatedAt;
  } else if (previousStatus === "已完成") {
    milestone.actualFinishAt = undefined;
  }
  if (milestone.status === "未开始") {
    milestone.actualStartAt = undefined;
    milestone.actualFinishAt = undefined;
  }
}
