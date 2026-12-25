import {progressSnapshot, retrospective} from "../core/retrospective.ts";
import { readFileSync, mkdirSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { safeError } from "../core/safeLog.ts";
import { isDailySummaryDue, localDateKey, type DailySummarizer } from "../core/dailySummary.ts";
import { withProjectMutation } from "../core/projectMutationQueue.ts";
import { acceptsGroupMessage, isCollaborationGroup, isGroupMonitoringEnabled } from "../core/groupCollaboration.ts";
import { MessageProcessor } from "../core/messageProcessor.ts";
import { inferOwner } from "../core/extractor.ts";
import { bindingKey, normalizeConfirmationPatch, partitionDailyConfirmations, type ConfirmationCandidate } from "../core/confirmation.ts";
import type { DailySummaryRun, ChatMessage, GroupNotifier, MessageArchive, ProjectRecord, TableStore } from "../core/types.ts";

interface DailySummaryRunnerConfig {
  timeZone: string;
  targetMinutes: number;
  retentionDays: number;
  maxConcurrent?: number;
  maxAttemptsPerDay?: number;
  retryBaseMs?: number;
  stateFile?: string;
}

interface RetryState {
  reason?: "bot_outside_chat" | "retry_exhausted";
  count: number;
  nextAt: number;
  delivery?: Pick<DailySummaryRun, "progress" | "proposedCount" | "confirmationCount" | "tableState" | "analyzedIds" | "pendingIds"> & { binding?: string; text: string; kind: "report" | "empty"; startedAt: number; messageCount: number; updates: number };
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
  // Legacy integrations may still pass these dependencies. Only ConfirmationCenter writes.
  processor?: MessageProcessor;
  refreshMessages?(project: ProjectRecord, dateKey: string, now: Date): Promise<void>;
  listMembers(chatId: string): Promise<Array<{ id: string; name: string }>>;
  syncProject?(project: ProjectRecord): Promise<void | { updated: number; skippedReason?: string }>;
  collectConfirmations?(project: ProjectRecord, candidates: ConfirmationCandidate[], messages: ChatMessage[], members: Array<{id:string;name:string}>): Promise<number>;
}

export class DailySummaryRunner {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private async acquire() {
    const queuedAt = performance.now();
    if (this.active < (this.config.maxConcurrent ?? 4)) this.active++;
    else await new Promise<void>(resolve => this.waiting.push(resolve));
    return Math.round(performance.now() - queuedAt);
  }
  private release() {
    const next = this.waiting.shift();
    if (next) next();
    else this.active--;
  }
  private readonly runningProjects = new Set<string>();
  // A persistently failing project (bot removed, table permission lost, bad
  // model output) used to be retried every tick until midnight, calling the
  // model each time. Back off and persist the daily cap and outbound payload.
  private readonly failures = new Map<string, RetryState>();
  private readonly config: DailySummaryRunnerConfig;
  private readonly dependencies: DailySummaryRunnerDependencies;

  constructor(config: DailySummaryRunnerConfig, dependencies: DailySummaryRunnerDependencies) {
    if (!Number.isSafeInteger(config.maxConcurrent ?? 4) || (config.maxConcurrent ?? 4) < 1) {
      throw new Error("日报并发上限必须为正整数");
    }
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
      coveredThrough, progress:(await this.dependencies.archive.getLatestDailySummaryRun(project.chatId))?.progress, messageCount: 0, appliedUpdateCount: 0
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
    state.delivery ||= { ...delivery, binding: bindingKey(project) };
    this.failures.set(key, state);
    this.persist();
    if (clock().getTime() - state.delivery.startedAt >= MAX_RUN_AGE_MS) return { projectId: project.id, status: "delivery_needs_review" };
    await this.dependencies.notifier.sendGroupMessage(project.chatId, state.delivery.text, [], {
      uuid: dailySummaryMessageUuid(project.chatId, dateKey, state.delivery.kind)
    });
    const completedAt = clock().toISOString();
    await this.dependencies.archive.markDailySummaryRun({ chatId: project.chatId, dateKey, completedAt,
      coveredThrough: new Date(state.delivery.startedAt).toISOString(),
      progress:state.delivery.progress,analyzedIds: state.delivery.analyzedIds, pendingIds: state.delivery.pendingIds,
      messageCount: state.delivery.messageCount, tableState: state.delivery.tableState,
      proposedCount: state.delivery.proposedCount, confirmationCount: state.delivery.confirmationCount,
      appliedUpdateCount: state.delivery.updates });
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
      if (!key.endsWith(`:${dateKey}`) && this.failures.get(key)?.reason!=="bot_outside_chat" && !this.failures.get(key)?.delivery && !this.runningProjects.has(projectId)) this.failures.delete(key);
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
      const queueMs = await this.acquire();
      try {
        const current = await withProjectMutation(project.id, () => this.dependencies.store.getProject(project.id));
        assertCurrentRun(dateKey, now, this.config.timeZone, clock);
        if (!isGroupMonitoringEnabled(current) || bindingKey(current)!==bindingKey(project)) {
          results.push({ projectId: project.id, status: "binding_changed" });
          return;
        }
        results.push(await this.runProject(current, dateKey, now, clock, queueMs));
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
        if(reason==="bot_outside_chat") for(const [key,row] of this.failures){
          if(key!==failureKey && key.slice(0,key.lastIndexOf(":"))===project.id && row.reason===reason && !row.delivery)
            this.failures.delete(key);
        }
        this.failures.set(failureKey, { ...this.failures.get(failureKey), count, reason, nextAt: clock().getTime() + base * 2 ** (count - 1) + Math.floor(Math.random() * base * 0.04) });
        this.persist();
        results.push({ projectId: project.id, status: "failed" });
      } finally {
        this.runningProjects.delete(project.id);
        this.release();
      }
    }));
    this.persist();
    const cutoff = new Date(now.getTime() - this.config.retentionDays * 24 * 60 * 60_000).toISOString();
    await this.dependencies.archive.pruneMessagesBefore(cutoff);
    return results;
  }

  private async runProject(project: ProjectRecord, dateKey: string, now: Date, clock: () => Date, queueMs: number) {
    const finish = (delivery: NonNullable<RetryState["delivery"]>) =>
      this.deliver(project,dateKey,now,delivery,clock);

    const checkCurrent = () => assertCurrentRun(dateKey, now, this.config.timeZone, clock);
    // Slow inference runs unlocked. Revalidate under group -> project locks before every commit.
    const commit = <T>(action: () => Promise<T>) =>
      withProjectMutation(`group:${project.chatId}`, () => withProjectMutation(project.id, async () => {
        const latest = await this.dependencies.store.getProject(project.id);
        checkCurrent();
        if (!isGroupMonitoringEnabled(latest) || bindingKey(latest)!==bindingKey(project)) {
          return { projectId:project.id, status:"binding_changed" };
        }
        return action();
      }));
    const previousRun = await this.dependencies.archive.getDailySummaryRun(project.chatId, dateKey);
    if (previousRun) return { projectId: project.id, status: "already_completed" };

    const delivery = this.failures.get(`${project.id}:${dateKey}`)?.delivery;
    checkCurrent();
    if (delivery && project.collaboration && delivery.startedAt < Date.parse(project.collaboration.enabledAt)) {
      // Preserve uncertain delivery evidence, but never replay a pre-disable summary after re-enabling.
      return { projectId: project.id, status: "delivery_needs_review" };
    }
    if (delivery?.kind==="report" && delivery.binding!==bindingKey(project)) {
      return { projectId:project.id, status:"delivery_needs_review" };
    }
    if (delivery) return commit(() => this.deliver(project, dateKey, now, delivery, clock));
    await this.dependencies.refreshMessages?.(project, dateKey, now);
    checkCurrent();
    // A successful history request proves this group is readable again.
    if(this.dependencies.refreshMessages)for(const [key,row] of this.failures) {
      if(key.slice(0,key.lastIndexOf(":"))===project.id && row.reason==="bot_outside_chat" && !row.delivery)
        this.failures.delete(key);
    }
    const latestRun = await this.dependencies.archive.getLatestDailySummaryRun(project.chatId);
    const archived = latestRun && latestRun.dateKey !== dateKey
      ? this.dependencies.archive.listUnanalyzed
        ? await this.dependencies.archive.listUnanalyzed(project.chatId,new Date(Date.parse(latestRun.coveredThrough ?? latestRun.completedAt)-36*3600000).toISOString(),now.toISOString())
        : await this.dependencies.archive.listAfter(project.chatId, latestRun.coveredThrough ?? latestRun.completedAt, now.toISOString())
      : await this.dependencies.archive.listByLocalDate(project.chatId, dateKey, this.config.timeZone);
    // Keep the paid-call budget at one batch per run. Carry the exact unprocessed
    // IDs independently of timestamps, including messages sent in the same second.
    const outstanding = latestRun?.pendingIds ?? [];
    const carried = outstanding.length
      ? await this.dependencies.archive.listByIds?.(project.chatId, outstanding) : [];
    if (!carried || carried.length !== outstanding.length) throw new Error("无法核验上一批未分析的消息");
    const queue = [...new Map([...carried, ...archived]
      .filter(message => !/^\/会后收录(?:\s|$)/.test((message.text??"").trim()) && message.chatId === project.chatId && acceptsGroupMessage(project, message.sentAt))
      .map(message => [message.id, message])).values()]
      .sort((a,b) => Date.parse(a.sentAt) - Date.parse(b.sentAt));
    const limit = this.dependencies.summarizer.maxMessages ?? 300;
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("日报消息批次上限必须为正整数");
    const messages = queue.slice(0, limit);
    const coverage = { analyzedIds: messages.map(m => m.id), pendingIds: queue.slice(limit).map(m => m.id) };
    if (!messages.length) {
      return commit(() => this.skipEmpty(project, dateKey, now, now.toISOString(), clock));
    }

    const members = await this.dependencies.listMembers(project.chatId).catch((error) => {
      console.warn("daily summary member lookup failed", safeError(error));
      return [];
    });
    checkCurrent();
    const started = performance.now();
    const result = await this.dependencies.summarizer.summarize({ project, messages, dateKey, members })
      .finally(() => console.log(JSON.stringify({
        status: "daily_summary_model_timing", projectId: project.id,
        activeProjects: this.active, queuedProjects: this.waiting.length, queueMs,
        modelMs: Math.round(performance.now() - started), pendingMessages: coverage.pendingIds.length
      })));
    checkCurrent();
    const body = coverage.pendingIds.length
      ? `**覆盖不完整** · 已分析 ${messages.length}/${queue.length} 条，剩余 ${coverage.pendingIds.length} 条未分析。下次定时汇总优先处理。\n\n${result.summary}`
      : result.summary;
    return commit(async () => {
      // Hard boundary: malformed model output cannot enter table writes or confirmations.
      if (isCollaborationGroup(project)) {
        return finish({
          text: formatDailySummary(project, dateKey, body, messages.length, 0),
          ...coverage, kind: "report", startedAt: now.getTime(), messageCount: messages.length, updates: 0, tableState: "not_applicable"
        });
      }
      const partition = partitionDailyConfirmations(result);
      const messageById = new Map(messages.map(message => [message.id, message]));
      const pending: ConfirmationCandidate[] = [...partition.pending, ...partition.automatic.map(update => {
        const proposed = normalizeConfirmationPatch(update);
        const source = messageById.get(update.sourceMessageId);
        const node = project.milestones.find(m => m.id === update.milestoneId);
        if (source && node && !node.actualStartAt && ["进行中","已完成"].includes(update.status || "")) {
          proposed.startDate = localDateKey(source.sentAt, this.config.timeZone);
        }
        return { sourceMessageIds: [update.sourceMessageId], milestoneId: update.milestoneId,
          proposed, reason: update.reason || "项目变化需要负责人确认" };
      })].map(item => {
        const proposed = { ...item.proposed };
        if (proposed.ownerId) {
          const owner = members.find(member => member.id === proposed.ownerId);
          const explicit = owner && members.filter(m => m.name === owner.name).length === 1 &&
            item.sourceMessageIds.some(id => {
              const source = messageById.get(id);
              return source && inferOwner(source.text, source.senderId, members)?.id === owner.id;
            });
          if (!explicit) delete proposed.ownerId;
        }
        return { ...item, proposed };
      });
      if (pending.length && !this.dependencies.collectConfirmations) throw new Error("待确认事项中心不可用，保留消息待重试。");
      const collected = pending.length
        ? await this.dependencies.collectConfirmations!(project, pending, messages, members) : 0;
      checkCurrent();
      const latest = await this.dependencies.store.getProject(project.id);
      checkCurrent();
      if (!isGroupMonitoringEnabled(latest) || bindingKey(latest) !== bindingKey(project)) {
        return { projectId: project.id, status: "binding_changed" };
      }
      const proposedCount = pending.filter(item => Object.keys(item.proposed).length).length;
      const tableState = !project.external?.bitableAppToken ? "unbound" : proposedCount ? "pending_confirmation" : "unchanged";
      const recap=retrospective(latest,dateKey,latestRun?.progress,members);
      const handovers=pending.filter(c=>c.proposed.ownerId && latest.milestones.some(m=>m.id===c.milestoneId && m.ownerId!==c.proposed.ownerId));
      const change=handovers.length ? "\n拟变更负责人 "+handovers.length+" 项，须核对原话后确认。" : "";
      const line = pending.length ? `\n\n待确认事项中心：本次识别 ${pending.length} 项，新增 ${collected} 项。发送 /待确认 查看并处理。` : "";
      return finish({
        text: formatDailySummary(project, dateKey, body + line + change + (recap?"\n\n"+recap:""), messages.length, proposedCount),
        ...coverage, progress:progressSnapshot(latest), kind: "report", startedAt: now.getTime(), messageCount: messages.length, updates: 0,
        proposedCount, confirmationCount: collected, tableState
      });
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
    : `项目表：${project.external?.bitableAppToken ? "" : "未绑定飞书表。"}拟改 ${updateCount} 项，本次未写表。人工确认后只写执行负责人、开始日期和理论日期。`;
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
