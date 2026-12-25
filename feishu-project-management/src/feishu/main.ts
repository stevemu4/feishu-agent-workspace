import { startRuntimeMonitor } from "../monitor/telemetry.mjs";
import { dirname, resolve } from "node:path";
import { FileTableStore } from "../adapters/fileTableStore.ts";
import { FileMessageArchive } from "../adapters/fileMessageArchive.ts";
import { FileMentionResponseStore } from "../adapters/fileMentionResponseStore.ts";
import { FileConfirmationStore } from "../adapters/fileConfirmationStore.ts";
import { ConfirmationCenter } from "../core/confirmationCenter.ts";
import { ConfirmationBitable } from "./confirmationBitable.ts";
import { ConfirmationController } from "./confirmationController.ts";
import { localDateKey, parseDailySummaryTime } from "../core/dailySummary.ts";
import { normalizeMentionTargets } from "../core/mentionResponseTracker.ts";
import { scanMentionResponses } from "../core/mentionResponseScanner.ts";
import { DEFAULT_REMINDER_POLICY, ReminderScanner, formatManualReminderResult } from "../core/reminderScanner.ts";
import type { ChatMessage, ProjectRecord } from "../core/types.ts";
import { DEFAULT_TEMPLATE, DEFAULT_TEMPLATE_ID } from "../cli/seed.ts";
import { DeepSeekChat } from "../llm/deepseekChat.ts";
import { DeepSeekDailySummarizer } from "../llm/deepseekDailySummarizer.ts";
import { DeepSeekPlanExtractor, type PlanSchedule } from "../llm/deepseekPlanExtractor.ts";
import { createDeepSeekProgressExtractor } from "../llm/deepseekProgressExtractor.ts";
import { QwenVision } from "../llm/qwenVision.ts";
import { copyBitableTemplate, readMilestonesFromBitableTemplate } from "./bitableTemplate.ts";
import { hydrateProjectGroupNames, listJoinedGroupChats, loadChatDirectoryEntry, loadChatName } from "./chatDirectory.ts";
import { bindingKey } from "../core/confirmation.ts";
import { withProjectMutation } from "../core/projectMutationQueue.ts";
import { listChatMembers, loadReplyContext, selectChatMembersByName } from "./chatContext.ts";
import { createFeishuEventDispatcher, createFeishuWsClient } from "./client.ts";
import { feishuConfig, validateFeishuConfig } from "./config.ts";
import { readFeishuDocument } from "./documentReader.ts";
import { DailySummaryRunner } from "./dailySummaryRunner.ts";
import { FeishuGroupNotifier } from "./feishuNotifier.ts";
import {
  formatHelp,
  formatProjectManagementConsole,
  formatWelcomeMessage,
  isProjectManagementCommand,
  parseHelpCommand,
  type HelpRuntimeInfo
} from "./helpCenter.ts";
import { readFeishuImage } from "./imageReader.ts";
import { listChatMessagesSince } from "./messageHistory.ts";
import { buildModelProjectContext, formatProjectContext, isProjectContextQuestion, type ProjectTemplateContext } from "./projectContext.ts";
import {
  canManageProjectInGroup,
  canOperateProject,
  formatProjectChoices,
  isListProjectGroupsCommand,
  parsePrivateProjectTableBindCommand,
  parsePrivateReminderCommand,
  resolveTargetGroup,
  resolveTargetProject
} from "./privateReminder.ts";
import { assertDeadlineRefreshSucceeded, refreshProjectDeadlinesFromBitable } from "./progressTableSync.ts";
import { toHumanMessageReaction } from "./reactionAdapter.ts";
import {
  extractDocumentReferences,
  isBindProjectTableCommand,
  isBindTemplateCommand,
  isBotMentioned,
  isDirectChat,
  isManualScanCommand,
  isPlanProjectCommand,
  parseBriefingCommand,
  isRetiredProposalCommand,
  isReminderCapabilityQuestion,
  isSelfProjectOwnerCommand,
  isShowTableCommand,
  parseBindTemplateCommand,
  parseBindProjectTableCommand,
  parseCreateProjectCommand,
  shouldIgnoreFeishuEvent,
  toChatMessage
} from "./messageAdapter.ts";
import { safeError } from "../core/safeLog.ts";
import { configureProcessTimeZone } from "../core/timeZone.ts";
import { acceptsGroupMessage, assertTableProject, isCollaborationGroup, isGroupMonitoringEnabled } from "../core/groupCollaboration.ts";
import { GroupCollaborationController, filterCollaborationMessages } from "./groupCollaborationController.ts";

import { ProjectClosure, snapshotRetryAlerts } from "./projectClosure.ts";

validateFeishuConfig();

// core/dates.ts (due dates, "周五" parsing, overdue maths) reads the machine's
// local clock, while the daily summary is pinned to DAILY_SUMMARY_TIME_ZONE.
// Pin the process to the same zone so reminders do not shift when the host
// machine is not in UTC+8. An explicit TZ in the environment still wins.
configureProcessTimeZone(feishuConfig.dailySummaryTimeZone);

const store = new FileTableStore(resolve(process.cwd(), feishuConfig.projectDataFile));
const messageArchive = new FileMessageArchive(resolve(process.cwd(), feishuConfig.dailySummaryArchiveFile));
const mentionResponseStore = new FileMentionResponseStore(resolve(process.cwd(), feishuConfig.mentionResponseDataFile));
const notifier = new FeishuGroupNotifier();
const closure = new ProjectClosure(store, feishuConfig.reminderOperatorIds,
  (chat,card) => notifier.sendCard(chat,card),
  (id,now) => snapshotRetryAlerts(resolve(process.cwd(),"data/daily-summary-retries.json"),id,now));
const confirmationCenter = new ConfirmationCenter({
  storage: new FileConfirmationStore(resolve(process.cwd(), feishuConfig.confirmationDataFile)),
  projects: store,
  operators: feishuConfig.reminderOperatorIds,
  backend: new ConfirmationBitable(),
  members: (chatId) => listChatMembers(chatId, true)
});
const confirmationController = new ConfirmationController(confirmationCenter, notifier);
const collaborationController = new GroupCollaborationController({
  store, operators: feishuConfig.reminderOperatorIds, group: loadChatDirectoryEntry,
  reply: (chatId, text) => notifier.sendGroupMessage(chatId, text),
  help: project => formatHelp({ topic: "collaboration" }, helpRuntimeInfo({ project, directChat: false }))
});
const progressExtractor = feishuConfig.deepseekApiKey && feishuConfig.progressExtractionMode !== "rules"
  ? createDeepSeekProgressExtractor({
    apiKey: feishuConfig.deepseekApiKey,
    baseUrl: feishuConfig.deepseekBaseUrl,
    model: feishuConfig.deepseekModel,
    timeoutMs: feishuConfig.llmTimeoutMs,
    mode: feishuConfig.progressExtractionMode === "llm" ? "llm" : "hybrid"
  })
  : undefined;

const scanner = new ReminderScanner(store, notifier);
const generalChat = feishuConfig.deepseekApiKey && feishuConfig.generalChatEnabled
  ? new DeepSeekChat({
    apiKey: feishuConfig.deepseekApiKey,
    baseUrl: feishuConfig.deepseekBaseUrl,
    model: feishuConfig.deepseekModel,
    timeoutMs: feishuConfig.llmTimeoutMs,
    systemPrompt: feishuConfig.generalChatSystemPrompt,
    maxReplyChars: feishuConfig.generalChatMaxReplyChars
  })
  : undefined;
const planExtractor = new DeepSeekPlanExtractor({
  apiKey: feishuConfig.deepseekApiKey,
  baseUrl: feishuConfig.deepseekBaseUrl,
  model: feishuConfig.deepseekModel,
  timeoutMs: feishuConfig.llmTimeoutMs
});
const vision = feishuConfig.qwenApiKey
  ? new QwenVision({
    apiKey: feishuConfig.qwenApiKey,
    baseUrl: feishuConfig.qwenBaseUrl,
    model: feishuConfig.qwenVisionModel,
    timeoutMs: Math.max(feishuConfig.llmTimeoutMs, 30_000),
    maxReplyChars: feishuConfig.generalChatMaxReplyChars
  })
  : undefined;
const dailySummarizer = feishuConfig.dailySummaryEnabled && feishuConfig.deepseekApiKey
  ? new DeepSeekDailySummarizer({
    apiKey: feishuConfig.deepseekApiKey,
    baseUrl: feishuConfig.deepseekBaseUrl,
    model: feishuConfig.deepseekModel,
    timeoutMs: feishuConfig.llmTimeoutMs,
    maxMessages: feishuConfig.dailySummaryMaxMessages
  })
  : undefined;
const dailySummaryRunner = dailySummarizer
  ? new DailySummaryRunner(
    {
      timeZone: feishuConfig.dailySummaryTimeZone,
      targetMinutes: parseDailySummaryTime(feishuConfig.dailySummaryTime),
      maxConcurrent: Number(process.env.DAILY_SUMMARY_MAX_CONCURRENT || 4),
      retentionDays: feishuConfig.dailySummaryRetentionDays,
      stateFile: resolve(process.cwd(), "data/daily-summary-retries.json")
    },
    {
      store,
      archive: messageArchive,
      summarizer: dailySummarizer,
      notifier,
      refreshMessages: backfillProjectMessagesForSummary,
      listMembers: listChatMembers,
      collectConfirmations: (project, candidates, messages, members) => confirmationCenter.collect(project, candidates, messages, members)
    }
  )
  : undefined;
const seenMessageIds = new Map<string, number>();
const processingMessageIds = new Set<string>();
const seenBotAddedEventIds = new Set<string>();
const MESSAGE_DEDUPE_TTL_MS = 24 * 60 * 60_000;
let activeTemplateSource = feishuConfig.feishuTemplateSource;
let mentionResponseScanRunning = false;
let activeTemplateContext: ProjectTemplateContext = {
  source: activeTemplateSource
};

await preloadProjectTemplate();
await hydrateProjectGroupNames(store);
await backfillTodayProjectMessages();

const eventDispatcher = createFeishuEventDispatcher({
  "im.message.receive_v1": handleReceiveMessage,
  "im.message.reaction.created_v1": handleReactionCreated,
  "im.chat.member.bot.added_v1": handleBotAdded,
  "card.action.trigger": (event: any) => (event?.event || event)?.action?.value?.project_closure ? closure.handle(event) : confirmationController.handleCard(event),
  "task.task.update_tenant_v1": () => undefined
});

const wsClient = createFeishuWsClient();
startRuntimeMonitor(wsClient);
await wsClient.start({ eventDispatcher });
void confirmationController.drain().catch(() => console.error("confirmation queue recovery failed"));

console.log(
  JSON.stringify(
    {
      status: "started",
      appId: feishuConfig.appId,
      dataDir: dirname(resolve(process.cwd(), feishuConfig.projectDataFile)),
      autoCreate: feishuConfig.projectAutoCreate,
      templateSourceConfigured: Boolean(activeTemplateSource),
      chatWhitelistSize: feishuConfig.chatWhitelist.size,
      reminderScannerEnabled: feishuConfig.reminderScannerEnabled,
      reminderScanIntervalMinutes: feishuConfig.reminderScanIntervalMinutes,
      mentionResponseReminderEnabled: feishuConfig.mentionResponseReminderEnabled,
      mentionResponseTimeoutHours: feishuConfig.mentionResponseTimeoutHours,
      mentionResponseScanIntervalMinutes: feishuConfig.mentionResponseScanIntervalMinutes,
      dailySummaryEnabled: Boolean(dailySummaryRunner),
      confirmationCenterEnabled: true,
      dailySummaryTime: dailySummaryRunner ? feishuConfig.dailySummaryTime : undefined,
      dailySummaryTimeZone: dailySummaryRunner ? feishuConfig.dailySummaryTimeZone : undefined,
      briefingWebUrl: feishuConfig.briefingWebUrl,
      progressExtractionMode: progressExtractor ? feishuConfig.progressExtractionMode : "rules",
      generalChatEnabled: Boolean(generalChat),
      deepseekModel: progressExtractor || generalChat ? feishuConfig.deepseekModel : undefined,
      visionEnabled: Boolean(vision),
      visionModel: vision ? feishuConfig.qwenVisionModel : undefined
    },
    null,
    2
  )
);

if (feishuConfig.reminderScannerEnabled) {
  setInterval(
    () => {
      runScheduledScan().catch((error) => console.error("scheduled scan failed", safeError(error)));
    },
    feishuConfig.reminderScanIntervalMinutes * 60_000
  );
}

if (feishuConfig.mentionResponseReminderEnabled) {
  setTimeout(() => runMentionResponseScan().catch((error) => console.error("mention response startup scan failed", safeError(error))), 3_000);
  setInterval(
    () => runMentionResponseScan().catch((error) => console.error("mention response scan failed", safeError(error))),
    feishuConfig.mentionResponseScanIntervalMinutes * 60_000
  );
}

if (dailySummaryRunner) {
  setTimeout(() => runDailySummaryTick().catch((error) => console.error("daily summary startup check failed", safeError(error))), 2_000);
  setInterval(
    () => runDailySummaryTick().catch((error) => console.error("daily summary scheduler failed", safeError(error))),
    60_000
  );
}

async function handleReceiveMessage(event: any): Promise<void> {
  if (shouldIgnoreFeishuEvent(event)) return;
  const message = toChatMessage(event);
  pruneSeenMessages();
  if (!message.id || seenMessageIds.has(message.id) || processingMessageIds.has(message.id)) return;
  processingMessageIds.add(message.id);
  let failed = false;

  try {
    const planRequested = isPlanProjectCommand(message.text);
    const proposalRetired = isRetiredProposalCommand(message.text);
    const briefingCommand = parseBriefingCommand(message.text);
    const briefingRequested = Boolean(briefingCommand);
    const helpCommand = parseHelpCommand(message.text);
    const managementRequested = isProjectManagementCommand(message.text);
    const addressed = isBotMentioned(event) || isDirectChat(event) || planRequested || proposalRetired || briefingRequested || Boolean(helpCommand) || managementRequested;
    console.log(JSON.stringify({
      status: "message_received",
      messageId: message.id,
      chatId: message.chatId,
      messageType: event?.message?.message_type,
      addressed,
      planRequested,
      briefingRequested,
      helpRequested: Boolean(helpCommand),
      managementRequested,
      textLength: message.text.length
    }));
    // Handle retired/moved commands before document reads, archiving or model calls.
    if (proposalRetired) {
      await notifier.sendGroupMessage(message.chatId, "项目提案功能已移除。发送 /帮助 查看项目进度、日报和催办功能。", [message.senderId]);
      return;
    }
    if (briefingCommand) {
      await notifier.sendGroupMessage(message.chatId, formatHelp({ topic: "briefing" }, helpRuntimeInfo({ directChat: isDirectChat(event) })), [message.senderId]);
      return;
    }
    const context = await loadReplyContext(message);
    if (/^\/会后收录(?:\s|$)/.test(message.text.trim())) {
      await confirmationController.handleText(message,isDirectChat(event));return;
    }
    if (await collaborationController.handleText(message, isDirectChat(event))) return;
    const groupProject = !isDirectChat(event) ? await store.getProjectByChatId(message.chatId) : undefined;
    if (isCollaborationGroup(groupProject) && /(?:^|\s)\/待确认(?:\s|$)/.test(message.text)) {
      await notifier.sendGroupMessage(message.chatId, "仅群协作的待确认问题会列在日报正文中，不使用项目表待确认中心，也不会修改表格。");
      return;
    }
    // Explicit review commands precede archiving, generic chat and table routes.
    if (await confirmationController.handleText(message, isDirectChat(event), context.replyTo)) return;
    const currentDocumentReferences = extractDocumentReferences(event);
    if (!isDirectChat(event)) {
      await trackMentionResponse(message);
      await archiveMappedProjectMessage(message);
    }
    const imageSource = message.imageKey
      ? { messageId: message.id, imageKey: message.imageKey }
      : addressed && context.replyTo?.imageKey
        ? { messageId: context.replyTo.id, imageKey: context.replyTo.imageKey }
        : undefined;
    if (imageSource && (addressed || isDirectChat(event))) {
      if (!vision) {
        await notifier.sendGroupMessage(
          message.chatId,
          "当前还没有配置视觉模型，所以能收到图片但不能理解内容。配置 QWEN_API_KEY 后即可使用 Qwen-VL 识图，DeepSeek 继续负责文字与项目进度。",
          [message.senderId]
        );
        return;
      }
      const image = await readFeishuImage(imageSource.messageId, imageSource.imageKey);
      const prompt = message.imageKey
        ? "请识别图片里的文字、表格和关键信息，并用中文简洁说明。不要猜测看不清的内容。"
        : message.text;
      const answer = await vision.analyze({
        prompt,
        image: image.data,
        mimeType: image.mimeType
      });
      await notifier.sendGroupMessage(message.chatId, answer, [message.senderId]);
      return;
    }

    if (helpCommand) {
      const directChat = isDirectChat(event);
      const project = directChat ? undefined : await store.getProjectByChatId(message.chatId);
      const manageableProjects = directChat ? await listManageableProjects(message.senderId) : undefined;
      await notifier.sendGroupMessage(
        message.chatId,
        formatHelp(helpCommand, helpRuntimeInfo({ project, manageableProjects, directChat })),
        [message.senderId]
      );
      return;
    }

    if (managementRequested) {
      if (!isDirectChat(event)) {
        await notifier.sendGroupMessage(
          message.chatId,
          "项目管理控制台只在私聊开放，避免把跨项目管理信息展示给群成员。请私聊我发送 `/项目管理`。",
          [message.senderId]
        );
        return;
      }
      const manageableProjects = await listManageableProjects(message.senderId);
      await closure.console(message.chatId, message.senderId,
        formatProjectManagementConsole(manageableProjects, feishuConfig.helpDocumentUrl),
        manageableProjects.some(project => !project.collaboration));
      return;
    }

    if (isDirectChat(event)) {
      const referencedSource = currentDocumentReferences[0]?.url || currentDocumentReferences[0]?.token;
      const privateHandled = await handlePrivateReminderControl(message, referencedSource);
      if (privateHandled) return;
      if (currentDocumentReferences.length && !planRequested) {
        await notifier.sendGroupMessage(
          message.chatId,
          "已收到方案文档。需要根据方案建项目表，请到目标项目群操作；需要制作宣讲 PPT，发送 /宣讲会 打开独立网页。",
          [message.senderId]
        );
        return;
      }
      if (
        planRequested ||
        isBindProjectTableCommand(message.text) ||
        Boolean(parseCreateProjectCommand(message.text)) ||
        isSelfProjectOwnerCommand(message.text)
      ) {
        await notifier.sendGroupMessage(
          message.chatId,
          "私聊只作为跨项目控制台，不会绑定或新建项目。请到目标项目群里发送建表、绑定或负责人设置指令；建好后即可回到私聊说“去某某群催人”。",
          [message.senderId]
        );
        return;
      }
    }

    if (!isDirectChat(event) && feishuConfig.projectAutoCreate) {
      await withProjectMutation(`group:${message.chatId}`, () => ensureProjectForMessage(message));
    }

    if (planRequested) {
      if (await denyUnlessGroupManager(message, await store.getProjectByChatId(message.chatId), "根据方案新建项目表")) return;
      const references = extractDocumentReferences(event);
      if (!references.length) {
        await notifier.sendGroupMessage(message.chatId, "我需要同一条消息里带方案文档卡片或链接，才能读取方案并生成项目进度表。", [message.senderId]);
        return;
      }

      const document = await readFeishuDocument(references[0]);
      const schedule = await planExtractor.extract({
        messageText: message.text,
        documentTitle: document.title,
        documentText: document.text,
        baseDate: new Date(message.sentAt)
      });
      const projectName = schedule.projectName || document.title || feishuConfig.projectDefaultName;
      const project = await createProjectForChat(message, projectName, schedule);
      await notifier.sendGroupMessage(message.chatId, formatProjectCreated(project, schedule), [message.senderId]);
      return;
    }

    if (addressed && isBindTemplateCommand(message.text)) {
      // The template is process-wide and affects every group's next project.
      if (!feishuConfig.reminderOperatorIds.has(message.senderId)) {
        await notifier.sendGroupMessage(message.chatId, "模板对所有项目群生效，只有机器人管理员可以更换。", [message.senderId]);
        return;
      }
      const command = parseBindTemplateCommand(message.text);
      if (!command) {
        await notifier.sendGroupMessage(message.chatId, "请把模板链接一起发来，例如：绑定模板 https://.../wiki/...", [message.senderId]);
        return;
      }
      const loaded = await loadTemplateFromSource(command.source, message.senderId);
      activeTemplateSource = command.source;
      activeTemplateContext = { ...loaded, source: command.source };
      await notifier.sendGroupMessage(
        message.chatId,
        `已绑定模板「${loaded.title || "未命名模板"}」，读取到 ${loaded.count} 个节点，使用数据表「${loaded.tableName || "默认表"}」。\n之后发送：新建项目 项目名称`,
        [message.senderId]
      );
      return;
    }

    if (addressed && isBindProjectTableCommand(message.text)) {
      const command = parseBindProjectTableCommand(message.text);
      const project = await store.getProjectByChatId(message.chatId);
      if (!command || !project) {
        await notifier.sendGroupMessage(
          message.chatId,
          "请先确认当前群已经有项目，再发送：绑定项目表 飞书多维表格链接",
          [message.senderId]
        );
        return;
      }
      if (await denyUnlessGroupManager(message, project, "更换项目表")) return;
      await bindProjectTable(project, command.source);
      await notifier.sendGroupMessage(
        message.chatId,
        `已重新绑定当前项目表。群消息将在晚间日报统一判断，表格经人工确认后只更新执行负责人、开始日期和理论日期。\n${project.external?.bitableUrl || ""}`,
        [message.senderId]
      );
      return;
    }

    if (addressed && isSelfProjectOwnerCommand(message.text)) {
      const project = await store.getProjectByChatId(message.chatId);
      if (!project) {
        await notifier.sendGroupMessage(message.chatId, "当前群还没有项目，请先发送方案并创建项目进度表。", [message.senderId]);
        return;
      }
      if (await denyUnlessGroupManager(message, project, "设置项目负责人")) return;
      await withProjectMutation(`group:${project.chatId}`, () => withProjectMutation(project.id, async () => {
        const current = await store.getProjectByChatId(project.chatId);
        if (!current?.active || bindingKey(current) !== bindingKey(project)) throw new Error("项目绑定已变化");
        current.ownerId = message.senderId;
        await store.updateProject(current);
      }));
      await notifier.sendGroupMessage(message.chatId, "已将你记录为当前项目负责人。", [message.senderId]);
      return;
    }

    if (addressed) {
      const command = parseCreateProjectCommand(message.text);
      if (command) {
        if (await denyUnlessGroupManager(message, await store.getProjectByChatId(message.chatId), "新建或重置项目")) return;
        const projectName = command.projectName || feishuConfig.projectDefaultName;
        const project = await createProjectForChat(message, projectName);
        await notifier.sendGroupMessage(message.chatId, formatProjectCreated(project), [message.senderId]);
        return;
      }
    }

    if (addressed && isReminderCapabilityQuestion(message.text)) {
      const project = await store.getProjectByChatId(message.chatId);
      await notifier.sendGroupMessage(message.chatId, formatReminderCapability(project), [message.senderId]);
      return;
    }

    if (addressed && isProjectContextQuestion(message.text)) {
      const project = await store.getProjectByChatId(message.chatId);
      await notifier.sendGroupMessage(
        message.chatId,
        formatProjectContext(project, activeTemplateContext),
        [message.senderId]
      );
      return;
    }

    if (addressed && isManualScanCommand(message.text)) {
      await withProjectMutation(`group:${message.chatId}`, () => ensureProjectForMessage(message));
      const project = await store.getProjectByChatId(message.chatId);
      if (isCollaborationGroup(project)) {
        const count = isGroupMonitoringEnabled(project) ? await runMentionResponseScan(message.chatId) : 0;
        await notifier.sendGroupMessage(message.chatId, formatCollaborationScanResult(project!, count));
        return;
      }
      const events = project ? await scanProjectReminders(project) : [];
      const latest = project && await store.getProject(project.id);
      await notifier.sendGroupMessage(message.chatId, formatManualReminderResult(latest, events.length), [message.senderId]);
      return;
    }

    if (addressed && isShowTableCommand(message.text)) {
      await withProjectMutation(`group:${message.chatId}`, () => ensureProjectForMessage(message));
      const project = await store.getProjectByChatId(message.chatId);
      await notifier.sendGroupMessage(message.chatId, formatProjectTable(project), [message.senderId]);
      return;
    }

    if (!isDirectChat(event) && await store.getProjectByChatId(message.chatId)) {
      console.log(JSON.stringify({
        status: "project_message_deferred_to_daily_summary",
        messageId: message.id,
        chatId: message.chatId
      }));
      if (addressed) {
        await notifier.sendGroupMessage(
          message.chatId,
          isCollaborationGroup(groupProject)
            ? isGroupMonitoringEnabled(groupProject)
              ? "已收录本群消息，今晚日报会整理讨论、决定、待办和风险。仅群协作不会修改项目表。"
              : "本群协作已关闭，不归档或催办；管理员可发送 /群协作 开启。"
            : "已收录这条项目消息。今晚日报会结合当天上下文统一判断，项目表经人工确认后只更新执行负责人、开始日期和理论日期。",
          [message.senderId]
        );
      }
      return;
    }

    if (addressed) await replyWithGeneralChat(message);
  } catch (error) {
    failed = true;
    console.error("failed to process feishu message", safeError(error));
    await notifier.sendGroupMessage(message.chatId, humanizeError(error), [message.senderId]);
  } finally {
    if (!failed) {
      seenMessageIds.set(message.id, Date.now());
    }
    processingMessageIds.delete(message.id);
  }
}

async function denyUnlessGroupManager(message: ChatMessage, project: ProjectRecord | undefined, action: string): Promise<boolean> {
  let group;
  try {
    group = await loadChatDirectoryEntry(message.chatId);
  } catch (error) {
    console.warn("group authority lookup failed", safeError(error));
  }
  if (canManageProjectInGroup(project, message.senderId, feishuConfig.reminderOperatorIds, group)) return false;
  await notifier.sendGroupMessage(
    message.chatId,
    `只有项目负责人、群主、群管理员或机器人管理员可以${action}。`,
    [message.senderId]
  );
  return true;
}

async function handleBotAdded(event: any): Promise<void> {
  const chatId = String(event?.chat_id || "").trim();
  if (!chatId || (feishuConfig.chatWhitelist.size > 0 && !feishuConfig.chatWhitelist.has(chatId))) return;
  const eventId = String(event?.event_id || event?.uuid || "").trim();
  if (eventId && seenBotAddedEventIds.has(eventId)) return;
  if (eventId) seenBotAddedEventIds.add(eventId);

  try {
    const project = await store.getProjectByChatId(chatId);
    await notifier.sendGroupMessage(
      chatId,
      formatWelcomeMessage(project, helpRuntimeInfo({ project, directChat: false }))
    );
    console.log(JSON.stringify({ status: "bot_welcome_sent", chatId, projectId: project?.id }));
  } catch (error) {
    console.error("failed to send bot welcome", safeError(error));
  }
}

async function ensureProjectForMessage(message: ChatMessage): Promise<void> {
  const existing = await store.getProjectByChatId(message.chatId);
  if (existing) return;
  if (!feishuConfig.projectAutoCreate || await store.hasClosedProject(message.chatId)) return;
  // First-message admission must never grant a normal member ownership.
  let group;
  try { group = await loadChatDirectoryEntry(message.chatId); }
  catch (error) { console.warn("auto-create authority lookup failed", safeError(error)); }
  if (!canManageProjectInGroup(undefined, message.senderId, feishuConfig.reminderOperatorIds, group)) return;

  await store.createProjectFromTemplate({
    templateId: feishuConfig.projectTemplateId || DEFAULT_TEMPLATE_ID,
    projectName: feishuConfig.projectDefaultName,
    boundAt: message.sentAt,
    chatId: message.chatId,
    groupName: await safeLoadChatName(message.chatId),
    ownerId: feishuConfig.projectDefaultOwnerId || message.senderId
  });
}

async function preloadProjectTemplate(): Promise<void> {
  if (feishuConfig.useDemoTemplate) {
    await store.saveTemplate(feishuConfig.projectTemplateId || DEFAULT_TEMPLATE_ID, DEFAULT_TEMPLATE);
    return;
  }

  if (!activeTemplateSource) return;
  const loaded = await loadTemplateFromSource(activeTemplateSource, feishuConfig.projectDefaultOwnerId || "unknown_owner");
  activeTemplateContext = { ...loaded, source: activeTemplateSource };
  console.log(JSON.stringify({ status: "template_loaded", title: loaded.title, tableName: loaded.tableName, count: loaded.count }));
}

async function loadTemplateFromSource(source: string, fallbackOwnerId: string): Promise<{ title?: string; tableName?: string; count: number }> {
  const result = await readMilestonesFromBitableTemplate(source, fallbackOwnerId);
  await store.saveTemplate(feishuConfig.projectTemplateId || DEFAULT_TEMPLATE_ID, result.milestones);
  return {
    title: result.template.title,
    tableName: result.tableName,
    count: result.milestones.length
  };
}

async function createProjectForChat(
  message: ChatMessage,
  projectName: string,
  schedule?: PlanSchedule
): Promise<ProjectRecord & { externalUrl?: string; permissionOpened?: boolean; permissionWarning?: string }> {
  return withProjectMutation(`group:${message.chatId}`, async () => {
    const current = await store.getProjectByChatId(message.chatId);
    if (current) assertTableProject(current);
    return createProjectForChatUnlocked(message, projectName, schedule);
  });
}

async function createProjectForChatUnlocked(
  message: ChatMessage,
  projectName: string,
  _schedule?: PlanSchedule
): Promise<ProjectRecord & { externalUrl?: string; permissionOpened?: boolean; permissionWarning?: string }> {
  const source = activeTemplateSource;
  const ownerId = feishuConfig.projectDefaultOwnerId || message.senderId;
  const copied = source ? await copyBitableTemplate(source, projectName, message.chatId) : undefined;
  if (copied && !copied.permissionOpened) {
    throw new Error(`进度表副本已创建，未切换绑定或发布链接。${copied.permissionWarning}`);
  }
  // Copies can receive new record IDs. Materialize the destination, never the source.
  const table = copied ? await readMilestonesFromBitableTemplate(`/base/${copied.appToken}`, ownerId) : undefined;
  const templateId = table ? `bound_${table.template.appToken}` : feishuConfig.projectTemplateId || DEFAULT_TEMPLATE_ID;
  if (table) await store.saveTemplate(templateId, table.milestones);
  // FileTableStore retires the previous binding and publishes the new one in one rename.
  const project = await store.createProjectFromTemplate({
    templateId, projectName, chatId: message.chatId, groupName: await safeLoadChatName(message.chatId),
    ownerId, boundAt: new Date().toISOString(),
    external: table ? externalBinding(table, copied?.url) : undefined
  });

  return {
    ...project,
    externalUrl: copied?.url,
    permissionOpened: copied?.permissionOpened,
    permissionWarning: copied?.permissionWarning
  };
}

let scheduledScanRunning = false;
async function runScheduledScan(): Promise<void> {
  if (scheduledScanRunning) return;
  scheduledScanRunning = true;
  try {
    const events = [];
    let skippedProjects = 0;
    for (const project of await store.listActiveProjects()) {
      if (isCollaborationGroup(project)) continue;
      try {
        events.push(...await scanProjectReminders(project));
      } catch (error) {
        skippedProjects += 1;
        console.error("skipped project reminder scan because deadline refresh failed", {
          projectId: project.id,
          error: safeError(error)
        });
      }
    }
    console.log(JSON.stringify({ status: "scheduled_scan_complete", reminders: events.length, skippedProjects }));
  } finally {
    scheduledScanRunning = false;
  }
}

async function trackMentionResponse(message: ChatMessage): Promise<void> {
  if (!feishuConfig.mentionResponseReminderEnabled) return;
  try {
    await withProjectMutation(`group:${message.chatId}`, async () => {
      if (!acceptsGroupMessage(await store.getProjectByChatId(message.chatId), message.sentAt)) return;
      const result = await mentionResponseStore.observe(
        message,
        normalizeMentionTargets(message),
        feishuConfig.mentionResponseTimeoutHours
      );
      if (result.created || result.resolved) {
        console.log(JSON.stringify({
          status: "mention_response_observed",
          messageId: message.id,
          chatId: message.chatId,
          created: result.created,
          resolved: result.resolved
        }));
      }
    });
  } catch (error) {
    console.error("failed to track mention response", {
      messageId: message.id,
      chatId: message.chatId,
      error: safeError(error)
    });
  }
}

async function handleReactionCreated(event: any): Promise<void> {
  if (!feishuConfig.mentionResponseReminderEnabled) return;
  const reaction = toHumanMessageReaction(event);
  if (!reaction) return;
  try {
    const result = await mentionResponseStore.resolveReaction(
      reaction.messageId,
      reaction.userId,
      reaction.reactedAt
    );
    if (!result?.resolved) return;
    console.log(JSON.stringify({
      status: "mention_response_resolved_by_reaction",
      sourceMessageId: reaction.messageId,
      chatId: result.chatId
    }));
  } catch (error) {
    console.error("failed to handle message reaction", {
      sourceMessageId: reaction.messageId,
      error: safeError(error)
    });
  }
}

async function runMentionResponseScan(chatId?: string): Promise<number> {
  if (mentionResponseScanRunning || !feishuConfig.mentionResponseReminderEnabled) return 0;
  mentionResponseScanRunning = true;
  try {
    const { reminders, failures } = await scanMentionResponses({
      waits: mentionResponseStore, projects: store, notifier, chatId,
      timeoutHours: feishuConfig.mentionResponseTimeoutHours,
      onError: error => console.error("failed to send mention response reminder", safeError(error))
    });
    if (reminders || failures) {
      console.log(JSON.stringify({ status: "mention_response_scan_complete", reminders, failures }));
    }
    return reminders;
  } finally {
    mentionResponseScanRunning = false;
  }
}

async function scanProjectReminders(project: ProjectRecord) {
  return withProjectMutation(`group:${project.chatId}`, () => withProjectMutation(project.id, async () => {
  const current = await store.getProject(project.id);
  if (!current?.active || bindingKey(current)!==bindingKey(project) || isCollaborationGroup(current)) {
    throw new Error("项目绑定已变化，本次跳过催办。");
  }
  project = current;
  const refreshed = await refreshProjectDeadlinesFromBitable(project);
  assertDeadlineRefreshSucceeded(refreshed);
  if (refreshed.skipped) console.warn(JSON.stringify({
    status:"milestone_reminder_skipped", projectId:project.id, skipped:refreshed.skipped,
    reasons:[...new Set(project.milestones.map(m=>m.reminderSkipReason).filter(Boolean))]
  }));
  if (refreshed.updated) {
    await store.updateProject(project);
    console.log(JSON.stringify({
      status: "project_deadlines_refreshed",
      projectId: project.id,
      updated: refreshed.updated,
      cleared: refreshed.cleared
    }));
  }
  return scanner.scan({ chatId: project.chatId });
  }));
}

async function runDailySummaryTick(): Promise<void> {
  if (!dailySummaryRunner) return;
  const results = await dailySummaryRunner.runDue();
  const changedResults = results.filter((result) => result.status !== "already_completed");
  if (changedResults.length) console.log(JSON.stringify({ status: "daily_summary_tick_complete", results: changedResults }));
}

async function archiveMappedProjectMessage(message: ChatMessage): Promise<void> {
  try {
    await withProjectMutation(`group:${message.chatId}`, async () => {
      if (!acceptsGroupMessage(await store.getProjectByChatId(message.chatId), message.sentAt)) return;
      await messageArchive.append(message);
    });
  } catch (error) {
    console.warn("failed to archive project group message", safeError(error));
  }
}

async function backfillTodayProjectMessages(): Promise<void> {
  if (!dailySummaryRunner) return;
  const now = new Date();
  const today = localDateKey(now, feishuConfig.dailySummaryTimeZone);
  const since = new Date(now.getTime() - 36 * 60 * 60_000);
  for (const project of await store.listActiveProjects()) {
    if (!isGroupMonitoringEnabled(project)) continue;
    try {
      const history = await listChatMessagesSince(project.chatId, since, now);
      const todayMessages = history.filter((message) =>
        localDateKey(message.sentAt, feishuConfig.dailySummaryTimeZone) === today
      );
      for (const message of filterCollaborationMessages(project, todayMessages)) await messageArchive.append(message);
      console.log(JSON.stringify({
        status: "daily_summary_history_backfilled",
        projectId: project.id,
        messages: todayMessages.length
      }));
    } catch (error) {
      console.warn("failed to backfill project group messages", {
        projectId: project.id,
        error: safeError(error)
      });
    }
  }
}

async function backfillProjectMessagesForSummary(
  project: ProjectRecord,
  _dateKey: string,
  now: Date
): Promise<void> {
  const latestRun = await messageArchive.getLatestDailySummaryRun(project.chatId);
  let since = latestRun
    ? new Date(Date.parse(latestRun.coveredThrough ?? latestRun.completedAt)-36*3600000)
    : new Date(now.getTime() - 36 * 60 * 60_000);
  const boundAt = project.collaboration?.enabledAt || project.boundAt;
  if (boundAt && since.getTime() < Date.parse(boundAt)) {
    since = new Date(boundAt);
  }
  const history = await listChatMessagesSince(project.chatId, since, now);
  for (const message of filterCollaborationMessages(project, history)) await messageArchive.append(message);
  console.log(JSON.stringify({
    status: "daily_summary_history_refreshed",
    projectId: project.id,
    messages: history.length,
    since: since.toISOString()
  }));
}

async function handlePrivateReminderControl(message: ChatMessage, referencedSource?: string): Promise<boolean> {
  const projects = await store.listActiveProjects();
  const manageable = projects.filter((project) =>
    canOperateProject(project, message.senderId, feishuConfig.reminderOperatorIds)
  );

  const bindCommand = parsePrivateProjectTableBindCommand(message.text, referencedSource);
  if (bindCommand) {
    const resolution = resolveTargetProject(projects, bindCommand.target);
    if (resolution.kind === "ambiguous") {
      const visible = resolution.projects.filter((project) => canOperateProject(project, message.senderId, feishuConfig.reminderOperatorIds));
      await notifier.sendGroupMessage(
        message.chatId,
        `“${bindCommand.target}”匹配到多个项目群，请使用完整群名：\n${formatProjectChoices(visible)}`,
        [message.senderId]
      );
      return true;
    }

    if (resolution.kind === "matched") {
      const project = resolution.project;
      if (!canOperateProject(project, message.senderId, feishuConfig.reminderOperatorIds)) {
        await notifier.sendGroupMessage(message.chatId, "你不是该项目负责人或管理员，不能更换项目表。", [message.senderId]);
        return true;
      }
      try {
        const chat = await loadChatDirectoryEntry(project.chatId);
        if (chat.mode !== "group") throw new Error("目标不是群聊");
        if (chat.name && chat.name !== project.groupName) {
          project.groupName = chat.name;
        }
      } catch (error) {
        await notifier.sendGroupMessage(
          message.chatId,
          `无法访问目标项目群“${project.groupName || project.name}”，请确认机器人仍在群里。`,
          [message.senderId]
        );
        return true;
      }

      await bindProjectTable(project, bindCommand.source);
      await notifier.sendGroupMessage(
        message.chatId,
        `已将“${project.groupName || project.name}”绑定到新的项目表。群消息将在晚间日报统一判断，表格经人工确认后只更新执行负责人、开始日期和理论日期。\n${project.external?.bitableUrl || ""}`,
        [message.senderId]
      );
      return true;
    }

    const groupResolution = resolveTargetGroup(await listJoinedGroupChats(), bindCommand.target);
    if (groupResolution.kind === "not_found") {
      await notifier.sendGroupMessage(
        message.chatId,
        `没有找到机器人已加入的“${bindCommand.target}”群，请确认群名和机器人是否已经入群。`,
        [message.senderId]
      );
      return true;
    }
    if (groupResolution.kind === "ambiguous") {
      await notifier.sendGroupMessage(
        message.chatId,
        `“${bindCommand.target}”匹配到多个机器人已加入的群，请使用完整群名：\n${groupResolution.groups.map((group) => `- ${group.name || "未命名群"}`).join("\n")}`,
        [message.senderId]
      );
      return true;
    }

    const group = await loadChatDirectoryEntry(groupResolution.group.chatId);
    const canCreate = feishuConfig.reminderOperatorIds.has(message.senderId) ||
      group.ownerId === message.senderId ||
      Boolean(group.managerIds?.includes(message.senderId));
    if (!canCreate) {
      await notifier.sendGroupMessage(message.chatId, "你不是目标群的群主、群管理员或机器人管理员，不能建立项目绑定。", [message.senderId]);
      return true;
    }

    const project = await createProjectFromExistingTable({
      source: bindCommand.source,
      chatId: group.chatId,
      groupName: group.name || bindCommand.target,
      ownerId: message.senderId
    });
    await notifier.sendGroupMessage(
      message.chatId,
      `已在“${project.groupName || project.name}”建立项目映射，读取 ${project.milestones.length} 个节点并绑定项目表。之后该群的进度监听、日报和催办会自动生效。\n${project.external?.bitableUrl || ""}`,
      [message.senderId]
    );
    return true;
  }

  if (isListProjectGroupsCommand(message.text)) {
    await notifier.sendGroupMessage(message.chatId, formatProjectChoices(manageable), [message.senderId]);
    return true;
  }

  const command = parsePrivateReminderCommand(message.text);
  if (command) {
    const resolution = resolveTargetProject(manageable, command.target);
    if (resolution.kind === "not_found") {
      await notifier.sendGroupMessage(
        message.chatId,
        `没有找到你可操作的「${command.target}」项目群。\n${formatProjectChoices(manageable)}`,
        [message.senderId]
      );
      return true;
    }
    if (resolution.kind === "ambiguous") {
      await notifier.sendGroupMessage(
        message.chatId,
        `“${command.target}”匹配到多个项目，请说得更具体：\n${formatProjectChoices(resolution.projects)}`,
        [message.senderId]
      );
      return true;
    }

    const project = resolution.project;
    if (!isGroupMonitoringEnabled(project)) {
      await notifier.sendGroupMessage(message.chatId, "目标群协作已关闭，请在目标群开启后再催办。");
      return true;
    }
    if (command.personName) {
      const matches = selectChatMembersByName(await listChatMembers(project.chatId), command.personName);
      if (matches.length === 0) {
        await notifier.sendGroupMessage(
          message.chatId,
          `在「${project.groupName || project.name}」里没有找到成员“${command.personName}”，没有发送催办。请确认对方的飞书显示名称。`,
          [message.senderId]
        );
        return true;
      }
      if (matches.length > 1) {
        await notifier.sendGroupMessage(
          message.chatId,
          `在「${project.groupName || project.name}」里找到多个与“${command.personName}”相近的成员：${matches.map((item) => item.name).join("、")}。请使用完整飞书姓名。`,
          [message.senderId]
        );
        return true;
      }
      const person = matches[0];
      const taskText = command.task
        ? `请跟进：${command.task}。请回复当前进展、卡点和预计完成时间。`
        : "请回复当前负责事项的最新进展、卡点和预计完成时间。";
      const delivered = await withProjectMutation(`group:${project.chatId}`, async () => {
        const current = await store.getProjectByChatId(project.chatId);
        if (!isGroupMonitoringEnabled(current) || current.id !== project.id ||
          !canOperateProject(current, message.senderId, feishuConfig.reminderOperatorIds)) return false;
        await notifier.sendGroupMessage(project.chatId, `${isCollaborationGroup(current) ? "群协作催办" : "项目催办"}｜${taskText}`, [person.id]);
        return true;
      });
      if (!delivered) {
        await notifier.sendGroupMessage(message.chatId, "群协作状态或管理权限已变化，本次未发送催办。");
        return true;
      }
      await notifier.sendGroupMessage(
        message.chatId,
        `已在「${project.groupName || project.name}」中 @${person.name} 发送催办${command.task ? `：${command.task}` : ""}。`,
        [message.senderId]
      );
      return true;
    }

    if (isCollaborationGroup(project)) {
      const count = await runMentionResponseScan(project.chatId);
      await notifier.sendGroupMessage(message.chatId, formatCollaborationScanResult(project, count));
      return true;
    }
    const events = await scanProjectReminders(project);
    const updated = await store.getProject(project.id) || project;
    await notifier.sendGroupMessage(
      message.chatId,
      formatManualReminderResult(updated, events.length, project.groupName || project.name),
      [message.senderId]
    );
    return true;
  }

  if (isManualScanCommand(message.text)) {
    await notifier.sendGroupMessage(
      message.chatId,
      `私聊催办时请指定项目群，避免催错项目。\n${formatProjectChoices(manageable)}`,
      [message.senderId]
    );
    return true;
  }

  if (isReminderCapabilityQuestion(message.text)) {
    await notifier.sendGroupMessage(
      message.chatId,
      `可以。你不用在项目群里下命令，私聊告诉我目标群即可。\n${formatProjectChoices(manageable)}`,
      [message.senderId]
    );
    return true;
  }

  return false;
}

function externalBinding(loaded: Awaited<ReturnType<typeof readMilestonesFromBitableTemplate>>, url?: string) {
  return {
    bitableAppToken: loaded.template.appToken,
    bitableUrl: loaded.template.url || url,
    tableId: loaded.tableId,
    rows: loaded.milestones.map(node => ({ name: node.name.trim(), recordId: node.id }))
  };
}

async function bindProjectTable(project: ProjectRecord, source: string) {
  assertTableProject(project);
  const loaded = await readMilestonesFromBitableTemplate(source, project.ownerId);
  await withProjectMutation(`group:${project.chatId}`, () => withProjectMutation(project.id, async () => {
    const current = await store.getProjectByChatId(project.chatId);
    if (!current?.active || bindingKey(current) !== bindingKey(project)) throw new Error("项目绑定已变化，请重新操作。");
    current.external = externalBinding(loaded, source);
    current.boundAt = new Date().toISOString();
    current.groupName = project.groupName;
    await store.updateProject(current);
    project.external = current.external;
  }));
}

async function createProjectFromExistingTable(input: {
  source: string;
  chatId: string;
  groupName: string;
  ownerId: string;
}): Promise<ProjectRecord> {
  return withProjectMutation(`group:${input.chatId}`, async () => {
    const current = await store.getProjectByChatId(input.chatId);
    if (current) assertTableProject(current);
    return createProjectFromExistingTableUnlocked(input);
  });
}

async function createProjectFromExistingTableUnlocked(input: {
  source: string; chatId: string; groupName: string; ownerId: string;
}): Promise<ProjectRecord> {
  const loaded = await readMilestonesFromBitableTemplate(input.source, input.ownerId);
  const templateId = `bound_${loaded.template.appToken}`;
  await store.saveTemplate(templateId, loaded.milestones);
  const project = await store.createProjectFromTemplate({
    templateId,
    projectName: inferProjectNameFromTable(loaded.template.title, input.groupName),
    chatId: input.chatId,
    groupName: input.groupName,
    ownerId: input.ownerId,
    boundAt: new Date().toISOString(),
    external: externalBinding(loaded, input.source)
  });
  return project;
}

function inferProjectNameFromTable(title: string | undefined, groupName: string): string {
  const cleaned = String(title || "")
    .replace(/[-｜|]?全流程的文档总览.*$/, "")
    .replace(/[-｜|]?项目进度表.*$/, "")
    .trim();
  return cleaned || groupName.replace(/(?:项目)?(?:上线)?沟通群$/, "").trim() || groupName;
}

async function safeLoadChatName(chatId: string): Promise<string | undefined> {
  try {
    return await loadChatName(chatId);
  } catch (error) {
    console.warn("failed to read project group name", safeError(error));
    return undefined;
  }
}

async function listManageableProjects(senderId: string): Promise<ProjectRecord[]> {
  return (await store.listActiveProjects()).filter((project) =>
    canOperateProject(project, senderId, feishuConfig.reminderOperatorIds)
  );
}

function helpRuntimeInfo(input: {
  project?: ProjectRecord;
  manageableProjects?: ProjectRecord[];
  directChat: boolean;
}): HelpRuntimeInfo {
  return {
    ...input,
    reminderScanIntervalMinutes: feishuConfig.reminderScanIntervalMinutes,
    mentionResponseReminderEnabled: feishuConfig.mentionResponseReminderEnabled,
    mentionResponseTimeoutHours: feishuConfig.mentionResponseTimeoutHours,
    dailySummaryTime: feishuConfig.dailySummaryTime,
    dailySummaryTimeZone: feishuConfig.dailySummaryTimeZone,
    briefingWebUrl: feishuConfig.briefingWebUrl,
    helpDocumentUrl: feishuConfig.helpDocumentUrl
  };
}

async function replyWithGeneralChat(message: ChatMessage): Promise<void> {
  if (!generalChat) {
    await notifier.sendGroupMessage(
      message.chatId,
      "我现在只能处理项目进度，还没有启用 DeepSeek 通用对话。请检查 DEEPSEEK_API_KEY 和 GENERAL_CHAT_ENABLED。",
      [message.senderId]
    );
    return;
  }

  const project = await store.getProjectByChatId(message.chatId);
  const reply = await generalChat.reply(
    `${message.chatId}:${message.senderId}`,
    message.text,
    buildModelProjectContext(project, activeTemplateContext)
  );
  await notifier.sendGroupMessage(message.chatId, reply, [message.senderId]);
}

function formatProjectTable(project: ProjectRecord | undefined): string {
  if (isCollaborationGroup(project)) return formatHelp({ topic: "collaboration" }, helpRuntimeInfo({ project, directChat: false }));
  if (!project) return "当前群还没有绑定项目表。请先发送：新建项目 项目名称";
  const lines = project.milestones.map((item) => {
    const plannedFinishAt = item.plannedFinishAt.startsWith("2099") ? "未填写" : item.plannedFinishAt;
    const owner = item.ownerId === "unknown_owner" ? "未填写" : item.ownerId;
    return `- ${item.name}｜${item.status}｜负责人 ${owner}｜计划 ${plannedFinishAt}｜提醒 ${item.reminderCount}`;
  });
  return `**${project.name}**\n${lines.join("\n")}`;
}

function formatReminderCapability(project: ProjectRecord | undefined): string {
  if (isCollaborationGroup(project)) return formatHelp({ topic: "collaboration" }, helpRuntimeInfo({ project, directChat: false }));
  if (!project) {
    return "可以催办，但当前群还没有绑定项目。先创建项目进度表，填写节点负责人和理论日期后，我会自动扫描，也可以直接说“去催人”。发送 `/帮助 催办` 可以查看完整规则。";
  }
  const unfinished = project.milestones.filter((item) => item.status !== "已完成" && !item.actualFinishAt);
  const withoutOwner = unfinished.filter((item) => !item.ownerId || item.ownerId === "unknown_owner").length;
  const withoutDeadline = unfinished.filter((item) => !item.plannedFinishAt || item.plannedFinishAt.startsWith("2099")).length;
  const missing = [
    withoutOwner ? `${withoutOwner} 个节点未填写执行负责人` : "",
    withoutDeadline ? `${withoutDeadline} 个节点未填写理论日期` : ""
  ].filter(Boolean);
  if (missing.length) {
    return `可以催办，我有权限在当前群发送消息并 @ 负责人。当前项目暂时无法准确催办：${missing.join("；")}。这些字段补齐后，可以直接说“去催人”，我也会按定时任务自动催办。`;
  }
  return "可以。我会根据理论日期、实际完成日期和前置依赖，在当前群 @ 节点负责人；多次提醒后仍满足到期或阻塞条件，会升级同步项目负责人。最后更新时间不参与催办。直接说“去催人”即可立即扫描，发送 `/帮助 催办` 可查看完整规则。";
}

function formatCollaborationScanResult(project: ProjectRecord, count: number): string {
  if (!isGroupMonitoringEnabled(project)) return "本群协作已关闭，请由管理员发送 /群协作 开启。";
  return `已检查「${project.groupName || project.name}」的 @ 待回应队列，本次发送 ${count} 条提醒。只提醒已超过 ${feishuConfig.mentionResponseTimeoutHours} 小时且尚未提醒的消息；扫描正在运行时不重复执行。仅群协作不按项目表日期催办。需要立即催指定成员，可私聊发送“去 ${project.groupName || project.name} 催张三，让他跟进设计稿”。`;
}

function formatProjectCreated(
  project: ProjectRecord & {
    externalUrl?: string;
    permissionOpened?: boolean;
    permissionWarning?: string;
  },
  schedule?: PlanSchedule
): string {
  const link = project.externalUrl ? `\n飞书项目表：${project.externalUrl}` : "";
  const permissionText = project.permissionOpened
    ? "\n权限：已核实当前群可编辑，链接分享已关闭。"
    : project.permissionWarning
      ? `\n权限：自动开放失败，原因：${project.permissionWarning}`
      : "";
  const scheduleText = schedule?.summary ? `\n已读取方案信息：${schedule.summary}。业务字段保持模板原样，后续变更由负责人确认。` : "";
  return `已基于模板建立项目「${project.name}」，读取 ${project.milestones.length} 个进度节点。${scheduleText}${permissionText}${link}\n发送“项目表”可以查看当前节点。`;
}

function humanizeError(error: unknown): string {
  const data = (error as any)?.response?.data;
  const code = data?.code;
  const message = String(data?.msg || (error as Error).message || "");
  if (code === 1254036 || /Bitable is copying/i.test(message)) {
    return "项目表还在飞书后台复制中，请稍等 30 秒后再试一次。";
  }
  if (/permission|forbidden|not authorized|无权限|未授权/i.test(message) || [99991663, 99991664, 99991668].includes(Number(code))) {
    return "我没有读取或编辑这个文档/表格的权限。请在方案文档和模板 Base 里给「项目进程管理」应用可阅读/可编辑权限后再试。";
  }
  if (/没有识别到方案文档 token|没有提取到正文|没有识别到/.test(message)) {
    return `我看到了建表请求，但没有读到可用的方案文档内容。请确认同一条消息里带了方案文档卡片或链接，并完成“引用文档授权”。`;
  }
  return `处理项目进度消息失败：${message || "未知错误"}`;
}

function pruneSeenMessages(now = Date.now()): void {
  for (const [messageId, seenAt] of seenMessageIds) {
    if (now - seenAt > MESSAGE_DEDUPE_TTL_MS) seenMessageIds.delete(messageId);
  }
  if (seenMessageIds.size <= 10_000) return;
  for (const messageId of seenMessageIds.keys()) {
    seenMessageIds.delete(messageId);
    if (seenMessageIds.size <= 10_000) break;
  }
}

process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
process.on("unhandledRejection", (reason) => {
  console.error("unhandled rejection", safeError(reason));
});
