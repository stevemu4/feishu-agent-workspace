export type MilestoneStatus =
  | "未开始"
  | "进行中"
  | "待确认"
  | "已完成"
  | "已延期"
  | "已阻塞";

export interface TemplateMilestone {
  id: string;
  name: string;
  ownerId: string;
  plannedFinishAt: string;
  dependencyIds: string[];
  notes?: string;
}

export interface MilestoneRecord extends TemplateMilestone {
  status: MilestoneStatus;
  actualStartAt?: string;
  actualFinishAt?: string;
  statusBeforeBlocked?: MilestoneStatus;
  recentUpdateSource?: string;
  recentUpdatedAt?: string;
  reminderSkipReason?: string;
  reminderCount: number;
  lastReminderAt?: string;
}

export interface ProjectRecord {
  closure?: { at: number; by: string; alerts: {date:string; reason:"retry_exhausted"|"delivery_unconfirmed"|"bot_outside_chat"}[] };
  consoleRemindersPaused?: boolean;
  id: string;
  name: string;
  chatId: string;
  groupName?: string;
  ownerId: string;
  createdAt: string;
  active: boolean;
  // Presence selects table-free group collaboration; old records remain project groups.
  collaboration?: {
    enabled: boolean;
    enabledAt: string;
    // Organization only: never authorizes cross-group reads, reports or table writes.
    parentProjectId?: string;
  };
  boundAt?: string;
  external?: {
    tableId?: string;
    rows?: Array<{name: string; recordId: string}>;
    bitableAppToken?: string;
    bitableUrl?: string;
  };
  milestones: MilestoneRecord[];
}

export interface ChatMessage {
  id: string;
  chatId: string;
  senderId: string;
  senderName?: string;
  text: string;
  sentAt: string;
  replyToMessageId?: string;
  messageType?: string;
  imageKey?: string;
  candidateUsers?: ChatUser[];
}

export interface ChatUser {
  id: string;
  name: string;
}

export interface MessageContext {
  replyTo?: ChatMessage;
}

export interface ExtractionResult {
  relevant: boolean;
  milestoneId?: string;
  status?: MilestoneStatus;
  ownerId?: string;
  ownerName?: string;
  plannedFinishAt?: string;
  note?: string;
  confidence: "low" | "medium" | "high";
  reason: string;
}

export interface ReminderPolicy {
  dueSoonDays: number;
  escalationThreshold: number;
  minReminderIntervalHours: number;
}

export type ReminderReason = "due_soon" | "overdue" | "blocked";

export interface ReminderEvent {
  projectId: string;
  chatId: string;
  milestoneId: string;
  ownerId: string;
  reason: ReminderReason;
  message: string;
  escalatedTo?: string;
}

export interface ProjectCreateInput {
  templateId: string;
  projectName: string;
  chatId: string;
  groupName?: string;
  ownerId: string;
  startDate?: string;
  external?: ProjectRecord["external"];
  boundAt?: string;
}

export interface TableStore {
  getTemplate(templateId: string): Promise<TemplateMilestone[]>;
  saveTemplate(templateId: string, milestones: TemplateMilestone[]): Promise<void>;
  createProjectFromTemplate(input: ProjectCreateInput): Promise<ProjectRecord>;
  getProject(projectId: string): Promise<ProjectRecord | undefined>;
  getProjectByChatId(chatId: string): Promise<ProjectRecord | undefined>;
  listActiveProjects(): Promise<ProjectRecord[]>;
  updateProject(project: ProjectRecord): Promise<void>;
}

export interface MessageListener {
  listen(): AsyncIterable<ChatMessage>;
}

export interface GroupNotifier {
  sendGroupMessage(chatId: string, text: string, mentionUserIds?: string[], options?: { uuid?: string }): Promise<void>;
}

export interface DailySummaryRun {
  chatId: string;
  dateKey: string;
  completedAt: string;
  // Message coverage ends before inference/delivery; do not skip messages received while waiting.
  coveredThrough?: string;
  messageCount: number;
  appliedUpdateCount: number;
  progress?: ReturnType<typeof import("./retrospective.ts").progressSnapshot>;
  analyzedIds?: string[];
  pendingIds?: string[];
  confirmationCount?: number;
  proposedCount?: number;
  tableState?: "not_applicable" | "unchanged" | "pending_confirmation" | "unbound";
}

export interface MessageArchive {
  append(message: ChatMessage): Promise<void>;
  listUnanalyzed?(chatId:string,after:string,until:string):Promise<ChatMessage[]>;
  listByIds?(chatId: string, ids: string[]): Promise<ChatMessage[]>;
  listByLocalDate(chatId: string, dateKey: string, timeZone: string): Promise<ChatMessage[]>;
  listAfter(chatId: string, afterExclusive: string, untilInclusive: string): Promise<ChatMessage[]>;
  getDailySummaryRun(chatId: string, dateKey: string): Promise<DailySummaryRun | undefined>;
  getLatestDailySummaryRun(chatId: string): Promise<DailySummaryRun | undefined>;
  markDailySummaryRun(run: DailySummaryRun): Promise<void>;
  pruneMessagesBefore(cutoff: string): Promise<void>;
}
