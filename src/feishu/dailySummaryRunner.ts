import { onceDelivery } from '../console/adapter-kit.mjs';
import { readFileSync, mkdirSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { safeError } from "../core/safeLog.ts";
import { isDailySummaryDue, localDateKey, toExtractionResult, type DailySummarizer } from "../core/dailySummary.ts";
import { withProjectMutation } from "../core/projectMutationQueue.ts";
import { acceptsGroupMessage, isCollaborationGroup, isGroupMonitoringEnabled } from "../core/groupCollaboration.ts";
import { MessageProcessor } from "../core/messageProcessor.ts";
import { partitionDailyConfirmations, type ConfirmationCandidate } from "../core/confirmation.ts";
import type { ChatMessage, GroupNotifier, MessageArchive, ProjectRecord, TableStore } from "../core/types.ts";

interface DailySummaryRunnerConfig {
  timeZone: string;
  targetMinutes: number;
  retentionDays: number;
  maxAttemptsPerDay?: number;
  retryBaseMs?: number;
  stateFile?: string;
}

interface RetryState {
  reason?: "bot_outside_chat" | "retry_exhausted";
  count: number;
  nextAt: number;
  delivery?: { text: string; kind: "report" | "empty"; startedAt: number; messageCount: number; updates: number };
}

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_MS = 10 * 60_000;
const MAX_RUN_AGE_MS = 50 * 60_000;

class ExpiredDailyRun extends Error {}

function assertCurrentRun(dateKey: string, startedAt: Date, timeZone: string, clock: () => Date): void {
  const current = clock();
  if (localDateKey(current, timeZone) !== dateKey || current.getTime() - startedAt.getTime() >= MAX_RUN_AGE_MS) {
    throw new ExpiredDailyRun("日报任务已跨日或超过 50 分钟，停止后续处理");
  }
}

export function dailySummaryMessageUuid(chatId: string, dateKey: string, kind: "report" | "empty"): string {
  // Feishu uuid max length is 50; chat ids are ~35 chars.
  return `ds-${kind[0]}-${dateKey.replace(/-/g, "")}-${chatId}`.slice(0, 50);
}

interface DailySummaryRunnerDependencies {
  store: TableStore;
  archive: MessageArchive;
  summarizer: DailySummarizer;
  notifier: GroupNotifier;
  processor: MessageProcessor;
  refreshMessages?(project: ProjectRecord, dateKey: string, now: Date): Promise<void>;
  listMembers(chatId: string): Promise<Array<{ id: string; name: string }>>;
  syncProject(project: ProjectRecord): Promise<unknown>;
  collectConfirmations?(project: ProjectRecord, candidates: ConfirmationCandidate[], messages: ChatMessage[], members: Array<{id:string;name:string}>): Promise<number>;
}

export class DailySummaryRunner {
  private readonly runningProjects = new Set<string>();
  // A persistently failing project (bot removed, table permission lost, bad
  // model output) used to be retried every tick until midnight, calling the
  // model each time. Back off and persist the daily cap and outbound payload.
  private readonly failures = new Map<string, RetryState>();
  private readonly config: DailySummaryRunnerConfig;
  private readonly dependencies: DailySummaryRunnerDependencies;

  constructor(config: DailySummaryRunnerConfig, dependencies: DailySummaryRunnerDependencies) {
    this.config = config;
    this.dependencies = dependencies;
    if (config.stateFile) {
      try {
        const state = JSON.parse(readFileSync(config.stateFile, "utf8"));
        if (state.version !== 1 || !Array.isArray(state.entries)) throw new Error("日报重试状态损坏");
        for (const [key, value] of state.entries) {
          if (typeof key !== "string" || !Number.isFinite(value?.count) || !Number.isFinite(value?.nextAt) ||
              (value.delivery && (!Number.isFinite(value.delivery.startedAt) || typeof value.delivery.text !== "string"))) throw new Error("日报重试状态损坏");
          this.failures.set(key, value);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }

  private persist(): void {
    const file = this.config.stateFile;
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({ version: 1, entries: [...this.failures] }), { mode: 0o600 });
    renameSync(temp, file);
  }

  private async skipEmpty(project: ProjectRecord, dateKey: string, now: Date, coveredThrough: string, clock: () => Date) {
    assertCurrentRun(dateKey, now, this.config.timeZone, clock);
    await this.dependencies.archive.markDailySummaryRun({
      chatId: project.chatId, dateKey, completedAt: clock().toISOString(),
      coveredThrough, messageCount: 0, appliedUpdateCount: 0
    });
    this.failures.delete(`${project.id}:${dateKey}`);
    this.persist();
    console.log(JSON.stringify({ status: "daily_summary_skipped_empty", projectId: project.id, dateKey }));
    return { projectId: project.id, status: "skipped_empty", updates: 0 };
  }

  private async deliver(project: ProjectRecord, dateKey: string, now: Date, delivery: NonNullable<RetryState["delivery"]>, clock: () => Date) {
    assertCurrentRun(dateKey, now, this.config.timeZone, clock);
    // Old persisted empty-card retries also become silent after upgrading.
    if (delivery.kind === "empty") {
      return this.skipEmpty(project, dateKey, now, new Date(delivery.startedAt).toISOString(), clock);
    }
    const key = `${project.id}:${dateKey}`;
    const state = this.failures.get(key) || { count: 0, nextAt: 0 };
    state.delivery ||= delivery;
    this.failures.set(key, state);
    this.persist();
    if (clock().getTime() - state.delivery.startedAt >= MAX_RUN_AGE_MS) return { projectId: project.id, status: "delivery_needs_review" };
    await this.dependencies.notifier.sendGroupMessage(project.chatId, state.delivery.text, [], {
      uuid: dailySummaryMessageUuid(project.chatId, dateKey, state.delivery.kind)
    });
    const completedAt = clock().toISOString();
    await this.dependencies.archive.markDailySummaryRun({ chatId: project.chatId, dateKey, completedAt,
      coveredThrough: new Date(state.delivery.startedAt).toISOString(),
      messageCount: state.delivery.messageCount, appliedUpdateCount: state.delivery.updates });
    console.log(JSON.stringify({ status: "daily_summary_delivered", projectId: project.id, dateKey, startedAt: now.toISOString(), completedAt }));
    const result = { projectId: project.id, status: "completed", updates: state.delivery.updates };
    this.failures.delete(key); this.persist();
    return result;
  }

  // The clock is read again after waits; tests may inject a controllable clock.
  async runDue(clock: () => Date = () => new Date()): Promise<Array<{ projectId: string; status: string; updates?: number }>> {
    const now = clock();
    if (!isDailySummaryDue(now, this.config.timeZone, this.config.targetMinutes)) return [];
    const dateKey = localDateKey(now, this.config.timeZone);
    const results: Array<{ projectId: string; status: string; updates?: number }> = [];
    const projects = await this.dependencies.store.listActiveProjects();
    // Clean only idle projects; a previous tick may still be finishing elsewhere.
    for (const key of this.failures.keys()) {
      const projectId = key.slice(0, key.lastIndexOf(":"));
      if (!key.endsWith(`:${dateKey}`) && !this.failures.get(key)?.delivery && !this.runningProjects.has(projectId)) this.failures.delete(key);
    }
    await Promise.all(projects.map(async (project) => {
      if (!isGroupMonitoringEnabled(project) || this.runningProjects.has(project.id)) return;
      const failureKey = `${project.id}:${dateKey}`;
      const failure = this.failures.get(failureKey);
      const maxAttempts = this.config.maxAttemptsPerDay ?? DEFAULT_MAX_ATTEMPTS;
      if (failure && (failure.count >= maxAttempts || failure.nextAt > now.getTime())) {
        results.push({ projectId: project.id, status: failure.count >= maxAttempts ? "failed_gave_up" : "retry_waiting" });
        return;
      }
      this.runningProjects.add(project.id);
      try {
        results.push(await withProjectMutation(project.id, async () => {
          const current=await this.dependencies.store.getProject(project.id);
          if (!isGroupMonitoringEnabled(current) || current.chatId!==project.chatId) return {projectId:project.id,status:"binding_changed"};
          assertCurrentRun(dateKey, now, this.config.timeZone, clock);
          return this.runProject(current,dateKey,now,clock);
        }));
      } catch (error) {
        if (error instanceof ExpiredDailyRun) {
          this.failures.set(failureKey, { ...this.failures.get(failureKey), count: maxAttempts, nextAt: clock().getTime() });
          this.persist();
          results.push({ projectId: project.id, status: "expired" });
          console.warn(JSON.stringify({ status: "daily_summary_expired", projectId: project.id, dateKey, startedAt: now.toISOString(), observedAt: clock().toISOString() }));
          return;
        }
        console.error("daily summary project failed", {
          projectId: project.id,
          chatId: project.chatId,
          error: safeError(error)
        });
        const count = (failure?.count || 0) + 1;
        const reason = /\bfeishuCode=230002\b/.test(safeError(error)) ? "bot_outside_chat" : "retry_exhausted";
        const base = this.config.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
        this.failures.set(failureKey, { ...this.failures.get(failureKey), count, reason, nextAt: clock().getTime() + base * 2 ** (count - 1) });
        this.persist();
        results.push({ projectId: project.id, status: "failed" });
      } finally {
        this.runningProjects.delete(project.id);
      }
    }));
    this.persist();
    const cutoff = new Date(now.getTime() - this.config.retentionDays * 24 * 60 * 60_000).toISOString();
    await this.dependencies.archive.pruneMessagesBefore(cutoff);
    return results;
  }

  async runManual(projectId: string, options: {preview: boolean; requestId: string}): Promise<{projectId: string; status: string; text?: string}> {
    if(this.runningProjects.has(projectId)) throw new Error('项目正在处理');
    this.runningProjects.add(projectId);
    try { return await withProjectMutation(projectId,async()=>{
      const project=await this.dependencies.store.getProject(projectId);
      if(!isGroupMonitoringEnabled(project)) throw new Error('项目已停用');
      const now=new Date();return this.runProject(project,localDateKey(now,this.config.timeZone),now,()=>new Date(),options);
    }); } finally {this.runningProjects.delete(projectId);}
  }
  private async runProject(project: ProjectRecord, dateKey: string, now: Date, clock: () => Date, manual?: {preview: boolean;requestId: string}) {
    const finish = async (delivery: NonNullable<RetryState["delivery"]>) => {
      if(!manual) return this.deliver(project,dateKey,now,delivery,clock);
      await onceDelivery((this.config.stateFile || 'data/daily-summary-retries.json')+'.console-deliveries.json',manual.requestId,{projectId:project.id,text:delivery.text},async uuid=>{
        await this.dependencies.notifier.sendGroupMessage(project.chatId,delivery.text,[],{uuid});return uuid;
      });
      return {projectId:project.id,status:'completed_manual',text:delivery.text};
    };

    const checkCurrent = () => assertCurrentRun(dateKey, now, this.config.timeZone, clock);
    const previousRun = await this.dependencies.archive.getDailySummaryRun(project.chatId, dateKey);
    if (!manual && previousRun) return { projectId: project.id, status: "already_completed" };

    const delivery = manual ? undefined : this.failures.get(`${project.id}:${dateKey}`)?.delivery;
    checkCurrent();
    if (delivery && project.collaboration && delivery.startedAt < Date.parse(project.collaboration.enabledAt)) {
      // Preserve uncertain delivery evidence, but never replay a pre-disable summary after re-enabling.
      return { projectId: project.id, status: "delivery_needs_review" };
    }
    if (delivery) return this.deliver(project, dateKey, now, delivery, clock);
    if(!manual?.preview) await this.dependencies.refreshMessages?.(project, dateKey, now);
    checkCurrent();
    const latestRun = await this.dependencies.archive.getLatestDailySummaryRun(project.chatId);
    const archived = latestRun && latestRun.dateKey !== dateKey
      ? await this.dependencies.archive.listAfter(project.chatId, latestRun.coveredThrough ?? latestRun.completedAt, now.toISOString())
      : await this.dependencies.archive.listByLocalDate(project.chatId, dateKey, this.config.timeZone);
    const messages = archived.filter(message => message.chatId === project.chatId && acceptsGroupMessage(project, message.sentAt));
    if (!messages.length) {
      if(manual) return {projectId:project.id,status:'skipped_empty',text:'今日没有可汇总的群消息，未发送、未写表。'};
      return this.skipEmpty(project, dateKey, now, now.toISOString(), clock);
    }

    const members = await this.dependencies.listMembers(project.chatId).catch((error) => {
      console.warn("daily summary member lookup failed", safeError(error));
      return [];
    });
    checkCurrent();
    const result = await this.dependencies.summarizer.summarize({ project, messages, dateKey, members });
    checkCurrent();
    if(manual?.preview) return {projectId:project.id,status:'preview',text:normalizeDailySummaryForCard(result.summary)+'\n\n仅预览：未发送、未写入项目表或待确认中心。'};
    // Hard boundary: malformed model output cannot enter table writes or confirmations.
    if (isCollaborationGroup(project)) {
      return finish({
        text: formatDailySummary(project, dateKey, result.summary, messages.length, 0),
        kind: "report", startedAt: now.getTime(), messageCount: messages.length, updates: 0
      });
    }
    const partition = partitionDailyConfirmations(result);
    const collected = partition.pending.length && this.dependencies.collectConfirmations
      ? await this.dependencies.collectConfirmations(project, partition.pending, messages, members) : 0;
    checkCurrent();
    const messageById = new Map(messages.map((message) => [message.id, message]));
    let appliedUpdateCount = 0;

    const highConfidenceUpdates = partition.automatic
      .filter((update) => update.confidence === "high")
      .sort((left, right) => {
        const leftTime = messageById.get(left.sourceMessageId)?.sentAt || "";
        const rightTime = messageById.get(right.sourceMessageId)?.sentAt || "";
        return leftTime.localeCompare(rightTime);
      });
    for (const update of highConfidenceUpdates) {
      checkCurrent();
      const sourceMessage = messageById.get(update.sourceMessageId);
      if (!sourceMessage) continue;
      const applied = await this.dependencies.processor.applyExtraction(
        sourceMessage,
        toExtractionResult(update),
        { notifyStatusChange: false }
      );
      // Local evidence can already be committed when a previous Bitable write
      // failed. It still needs remote synchronization before completing the run.
      if (applied.handled || applied.reason === "duplicate_message") appliedUpdateCount += 1;
    }

    if (appliedUpdateCount > 0) {
      const updatedProject = await this.dependencies.store.getProject(project.id);
      checkCurrent();
      if (updatedProject) await this.dependencies.syncProject(updatedProject);
    }

    return finish({
      text: formatDailySummary(project, dateKey, result.summary + (partition.pending.length && this.dependencies.collectConfirmations ? `\n\n待确认事项中心：新增 ${collected} 项，发送 /待确认 查看并处理。` : ""), messages.length, appliedUpdateCount),
      kind: "report", startedAt: now.getTime(), messageCount: messages.length, updates: appliedUpdateCount
    });
  }
}

function formatDailySummary(
  project: ProjectRecord,
  dateKey: string,
  summary: string,
  messageCount: number,
  updateCount: number
): string {
  const body = normalizeDailySummaryForCard(summary);
  const tableLine = isCollaborationGroup(project)
    ? "仅群协作：独立总结本群讨论、决定、待办和风险，不读取或修改项目表。"
    : updateCount > 0
    ? `项目表：已依据原始群消息复核 ${updateCount} 项；只写执行负责人、开始日期和理论日期。`
    : "项目表：执行负责人、开始日期和理论日期今日没有达到自动写入条件的新变化；不确定内容仅列入待确认。";
  return `**${project.name}｜${dateKey} 群聊日报**\n\n${body}\n\n**处理结果**\n- 已复核 ${messageCount} 条群消息\n- ${tableLine}`;
}

export function normalizeDailySummaryForCard(summary: string): string {
  const lines = summary.replace(/\r\n?/g, "\n").split("\n");
  while (lines.length && !lines[0].trim()) lines.shift();
  if (lines[0] && /^#{1,6}\s+.*(?:群聊)?日报\s*$/i.test(lines[0].trim())) lines.shift();

  const normalized = lines.map((line) => {
    const trimmed = line.trim();
    if (/^-{3,}$/.test(trimmed)) return "";
    const heading = trimmed.match(/^#{1,6}\s+(.+)$/);
    return heading ? `**${heading[1].trim()}**` : line;
  }).join("\n");

  return normalized.replace(/\n{3,}/g, "\n\n").trim() || "今日暂无可确认的项目进展。";
}
