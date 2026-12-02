import type { ProjectRecord } from "../core/types.ts";
import { isCollaborationGroup, isGroupMonitoringEnabled } from "../core/groupCollaboration.ts";

export type HelpTopic =
  | "collaboration"
  | "overview"
  | "project"
  | "binding"
  | "reminder"
  | "daily"
  | "confirmation"
  | "briefing";

export interface HelpCommand {
  topic: HelpTopic;
}

export interface HelpRuntimeInfo {
  project?: ProjectRecord;
  manageableProjects?: ProjectRecord[];
  directChat: boolean;
  reminderScanIntervalMinutes: number;
  mentionResponseReminderEnabled: boolean;
  mentionResponseTimeoutHours: number;
  dailySummaryTime: string;
  dailySummaryTimeZone: string;
  briefingWebUrl?: string;
  helpDocumentUrl?: string;
}

const TOPIC_ALIASES: Array<[HelpTopic, RegExp]> = [
  ["collaboration", /(群协作|子群|无表格|不绑表)/],
  ["confirmation", /(待确认|确认中心)/],
  ["reminder", /(催办|催人|提醒|到期|逾期)/],
  ["daily", /(日报|日结|总结)/],
  ["briefing", /(宣讲会|宣讲|培训)/],
  ["binding", /(绑定|关联|项目群)/],
  ["project", /(项目表|进度表|建表|项目进度|更新)/]
];

export function parseHelpCommand(text: string): HelpCommand | undefined {
  const normalized = normalize(text);
  const slash = normalized.match(/(?:^|\s)\/(?:帮助|help)(?:\s+(.+))?$/i);
  if (slash) return { topic: resolveTopic(slash[1] || "") ?? "overview" };

  if (/^(?:帮助|help|使用说明|功能说明|你能做什么|你会做什么|你有什么功能|有哪些功能|这个机器人能干嘛|怎么使用这个机器人)$/i.test(normalized)) {
    return { topic: "overview" };
  }

  if (/(怎么用|如何使用|使用说明|规则|逻辑|怎么工作|能做什么)/.test(normalized)) {
    const topic = resolveTopic(normalized, false);
    if (topic) return { topic };
  }

  return undefined;
}

export function isProjectManagementCommand(text: string): boolean {
  const normalized = normalize(text);
  return /(?:^|\s)\/项目管理$/i.test(normalized) || /^(?:打开项目管理|进入项目管理|管理项目)$/i.test(normalized);
}

export function formatHelp(command: HelpCommand, info: HelpRuntimeInfo): string {
  if (command.topic === "collaboration" || (isCollaborationGroup(info.project) && ["project", "binding", "reminder", "daily", "confirmation"].includes(command.topic))) {
    return appendDocumentLink(formatCollaborationHelp(info), info.helpDocumentUrl);
  }
  if (command.topic === "confirmation") return appendDocumentLink(formatConfirmationHelp(),info.helpDocumentUrl);
  const body = command.topic === "overview"
    ? formatOverview(info)
    : command.topic === "project"
      ? formatProjectHelp(info)
      : command.topic === "binding"
        ? formatBindingHelp(info)
        : command.topic === "reminder"
          ? formatReminderHelp(info)
          : command.topic === "daily"
            ? formatDailyHelp(info)
            : formatBriefingHelp(info);
  return appendDocumentLink(body, info.helpDocumentUrl);
}

export function formatProjectManagementConsole(
  projects: ProjectRecord[],
  helpDocumentUrl?: string
): string {
  const projectLines = projects.length
    ? projects.map((project) =>
      `- ${project.groupName || "群名未记录"}｜${isCollaborationGroup(project) ? `仅群协作${isGroupMonitoringEnabled(project) ? "（已开启）" : "（已关闭）"}${project.collaboration?.parentProjectId ? "｜已关联项目" : ""}` : `项目：${project.name}｜节点 ${project.milestones.length}`}`
    ).join("\n")
    : "- 当前没有你可管理的已绑定项目群";
  return appendDocumentLink(
    `**项目管理控制台**\n\n` +
    `**我可以替你操作的项目**\n${projectLines}\n\n` +
    `项目表项目结束时，点「选择结项项目」，核对项目和群名后点「确认结项」。\n\n` +
    `**常用私聊指令**\n` +
    `- 无需表格的子群：在目标群由管理员发送 \`/群协作 开启\`；开启后可在此指定群和成员催办\n` +
    `- \`/待确认\`：查看并处理自己可管理项目的待确认事项\n` +
    `- \`列出项目群\`：查看可管理项目\n` +
    `- \`去 某某群 催人\`：按理论日期扫描该项目\n` +
    `- \`去 某某群 催张三，让他跟进设计稿\`：在目标群直接 @ 指定成员\n` +
    `- \`绑定 某某群 项目表 <多维表格链接>\`：建立或更换项目绑定\n` +
    `- \`/帮助\`：查看全部能力`,
    helpDocumentUrl
  );
}

export function formatWelcomeMessage(project: ProjectRecord | undefined, info: HelpRuntimeInfo): string {
  if (isCollaborationGroup(project)) return formatCollaborationHelp({ ...info, project });
  const binding = project
    ? `当前群已绑定项目「${project.name}」，共 ${project.milestones.length} 个节点。群消息监听、日报和催办已经生效。`
    : "当前群尚未绑定项目。无需表格时，请群主或管理员在本群发送 `/群协作 开启`。需要管理项目表时，可以私聊发送 `绑定 群名 项目表 <飞书多维表格链接>`。";
  return appendDocumentLink(
    `**你好，我是项目进度管理 Agent**\n\n` +
    `${binding}\n\n` +
    `我可以根据群消息更新项目表、每天生成群聊日报、按理论日期自动催办，宣讲 PPT 请到独立网页制作。\n\n` +
    `发送 \`/帮助\` 查看全部能力；项目负责人可以私聊发送 \`/项目管理\`。`,
    info.helpDocumentUrl
  );
}

function formatOverview(info: HelpRuntimeInfo): string {
  if (isCollaborationGroup(info.project)) return formatCollaborationHelp(info) + "\n\n制作宣讲 PPT 请发送 /宣讲会 打开独立网页；私聊 /项目管理 查看可管理的群。";
  const status = info.project
    ? `当前项目：**${info.project.name}**｜节点 ${info.project.milestones.length}${info.project.external?.bitableUrl ? `｜[打开项目表](${info.project.external.bitableUrl})` : ""}`
    : info.directChat
      ? `你可管理的项目：${info.manageableProjects?.length || 0} 个`
      : "当前群尚未绑定项目";
  return `**项目进度管理 Agent 使用帮助**\n\n` +
    `${status}\n\n` +
    `**核心能力**\n` +
    `- 仅群协作：无需表格，管理员在目标群发送 \`/群协作 开启\`；独立日报、@ 未回应提醒及私聊指定成员催办，说明 \`/帮助 群协作\`\n` +
    `- 待确认事项中心：保留原消息依据，负责人可确认、修改、暂缓；入口 \`/待确认\`，说明 \`/帮助 待确认\`\n` +
    `- 项目表：白天归档群消息，晚间日报统一判断，只更新执行负责人、开始日期和理论日期\n` +
    `- 自动催办：依据理论日期、实际完成日期和依赖关系提醒负责人\n` +
    `- @ 待回应：${info.mentionResponseReminderEnabled ? `被 @ 人 ${info.mentionResponseTimeoutHours} 小时未在群内回应时提醒一次` : "当前未启用"}\n` +
    `- 群聊日报：每天 ${info.dailySummaryTime} 自动总结项目进展并复核高置信更新\n` +
    `- 项目宣讲会：已迁至独立网页，命令 \`/宣讲会\` 打开入口\n\n` +
    `**分类帮助**\n` +
    `发送 \`/帮助 项目表\`、\`/帮助 绑定\`、\`/帮助 催办\`、\`/帮助 日报\` 或 \`/帮助 宣讲会\`.` +
    (info.directChat ? `\n\n发送 \`/项目管理\` 打开私聊管理控制台。` : "");
}

function formatProjectHelp(info: HelpRuntimeInfo): string {
  const current = info.project
    ? `当前群已绑定「${info.project.name}」${info.project.external?.bitableUrl ? `：[打开项目表](${info.project.external.bitableUrl})` : "。"}`
    : "当前群尚未绑定项目。";
  return `**项目表与进度更新**\n\n${current}\n\n` +
    `- 建表、换绑和认领负责人仅限当前负责人、群主、群管理员或机器人管理员；全局模板仅机器人管理员可更换。\n` +
    `- 在项目群发送方案文档并说明“阅读方案，给我项目进度表”，机器人会按模板创建专属项目表。\n` +
    `- 已绑定群的普通消息无需 @ 机器人，白天只归档，不会立即改表。\n` +
    `- 每天 ${info.dailySummaryTime} 的日报统一复核当天上下文并判断可写变化。\n` +
    `- 不确定事项进入 \`/待确认\`；项目负责人或机器人管理员明确确认后，可立即写入所选节点的三项白名单字段。\n` +
    `- 项目表只自动写入执行负责人、开始日期和理论日期；状态、实际完成、进度说明和最后更新时间不会由机器人写入。\n` +
    `- 在群里发送“项目表”可查看当前节点摘要。`;
}

function formatBindingHelp(info: HelpRuntimeInfo): string {
  return `**项目群绑定**\n\n` +
    `推荐由负责人私聊操作，避免在项目群公开下管理指令。\n\n` +
    `不需要项目表的群，请在目标群发送 \`/群协作 开启\`。\n\n` +
    `- \`绑定 某某群 项目表 <飞书多维表格链接>\`\n` +
    `- \`/绑定项目表 某某群 <飞书多维表格链接>\`\n` +
    `- \`列出项目群\` 查看自己可以操作的项目\n\n` +
    `只有目标群的群主、群管理员、项目负责人或已配置的机器人管理员可以绑定。` +
    (info.directChat ? "" : " 请私聊机器人完成绑定。");
}

function formatReminderHelp(info: HelpRuntimeInfo): string {
  return `**自动催办规则**\n\n` +
    `- 每 ${info.reminderScanIntervalMinutes} 分钟扫描所有进行中的项目。\n` +
    `- 每次催办前重新读取飞书项目表的当前理论日期；日期为空时不催办。\n` +
    `- 节点存在实际完成日期，或状态为“已完成”时停止催办。\n` +
    `- 理论日期前 2 天进入“即将到期”提醒；超过理论日期进入“已逾期”提醒。\n` +
    `- 前置依赖未完成，且节点已开始或临近理论日期时，标记为“已阻塞”并提醒。\n` +
    `- 同一节点从实际发送完成起 12 小时内不会重复提醒；扫描未结束时不再积压新的定时扫描。\n` +
    `- 已发送 3 次提醒后，后续仍满足条件时升级同步项目负责人。\n` +
    `- 最后更新时间只用于追溯，绝不会作为催办日期。\n\n` +
    `**@ 消息待回应提醒**\n` +
    `- 仅已绑定项目群中的人与人 @ 会进入等待队列，@ 机器人和 @ 自己不会触发。\n` +
    `- 被 @ 人之后在同一群发出任何真人消息，或本人对被 @ 的原消息点表情反应，就视为已回应；不要求使用“回复”按钮。\n` +
    `- 别人点表情、本人对别的消息点表情，不会关闭这条等待。\n` +
    `- 超过 ${info.mentionResponseTimeoutHours} 小时仍未回应时，机器人只提醒一次；不会读取已读回执，也不会修改项目表。\n\n` +
    `群内发送“去催人”可立即扫描当前项目；负责人也可以私聊发送“去 某某群 催人”。`;
}

function formatDailyHelp(info: HelpRuntimeInfo): string {
  return `**群聊日报规则**\n\n` +
    `- 每天 ${info.dailySummaryTime}（${info.dailySummaryTimeZone}）逐个已绑定项目群生成日报。\n` +
    `- 汇总当天已确认进展、风险与阻塞、待确认事项和下一步。\n` +
    `- 只有同时指向已有节点和原始消息的高置信变化才会自动写回项目表。\n` +
    `- 自动写表仅限执行负责人、开始日期和理论日期。\n` +
    `- 模糊内容及同节点冲突进入待确认事项中心，保留原消息，发送 \`/待确认\` 处理。\n` +
    `- 本次统计期间没有新的群消息（0 条）时跳过日报，不生成总结、不发送空日报。\n` +
    `- 日报卡片使用飞书可直接显示的粗体分区，不展示 Markdown 的 # 标题符号。\n` +
    `- 失败后按 10、20 分钟间隔重试，当天最多 3 次，重启保留计数；发送结果长期不明时停止自动重发，需核验。\n` +
    `- 任务跨日或执行超过 50 分钟时停止后续处理，不补发过期日报；尚未覆盖的消息留给下一次日报。\n` +
    `- 每个项目群独立归档和总结，不会混用其他项目的消息。`;
}

function formatConfirmationHelp(): string {
  return `**待确认事项中心**\n\n` +
    `晚间日报统一收录不确定或冲突信息。白天可在项目群回复原消息，发送 \`/待确认 收录\`。\n\n` +
    `- \`/待确认\`：本群待确认项；私聊仅显示自己可管理的项目，每页 3 项\n` +
    `- \`/待确认 2\`：下一页；\`/待确认 暂缓列表\`：查看暂缓项\n` +
    `- \`/待确认 查看 编号\`：查看原消息、建议变更及最新版本\n` +
    `- \`/待确认 修改 编号 节点=节点全名 负责人=张三 理论日期=2026-10-18\`：生成新草稿，仍须确认\n` +
    `- \`/待确认 确认 编号 v2\`、\`/待确认 暂缓 编号 v2\`、\`/待确认 恢复 编号 v2\`：替换为卡片的真实编号和版本\n\n` +
    `群成员可以查看和收录本群事项；只有项目负责人或机器人管理员可以处理。可编辑节点、负责人、开始日期、理论日期；负责人须为群内唯一姓名，日期使用 YYYY-MM-DD。字段填“不改”可撤销该字段的拟议变更。\n\n` +
    `确认只更新指定节点的执行负责人、开始日期和理论日期；没有建议字段时只记录知悉，不改表。飞书值已变化时会刷新参考值并要求再次确认；写入结果不明时保留内容，使用最新卡片重试。卡片按钮需要启用飞书 card.action.trigger 回调，文字指令不依赖该回调。`;
}

function formatBriefingHelp(info: HelpRuntimeInfo): string {
  const link = info.briefingWebUrl ? `\n\n[打开项目宣讲台](${info.briefingWebUrl})` : "\n网页入口暂未配置，请联系管理员。";
  return "**项目宣讲会已迁至独立网页**\n\n在网页上传方案、校对宣讲内容并下载可编辑 PPT。飞书机器人不再生成宣讲卡片。" + link;
}

function formatCollaborationHelp(info: HelpRuntimeInfo): string {
  const project = info.project;
  const state = isCollaborationGroup(project)
    ? `本群仅群协作：${isGroupMonitoringEnabled(project) ? "已开启" : "已关闭"}。${project?.collaboration?.parentProjectId ? "已记录项目归属。" : "未关联项目，可独立使用。"}`
    : project ? "本群已使用项目表模式；仅群协作适用于另外的设计等子群。" : "本群尚未开启仅群协作。";
  return `**仅群协作｜无需绑定表格**\n\n${state}\n\n` +
    `- \`/群协作 开启\`、\`/群协作 关闭\`、\`/群协作 状态\`\n` +
    `- 开启、关闭及关联由本群负责人、群主、群管理员或机器人管理员操作；开启者记为本群负责人，可从私聊管理。\n` +
    `- 开启后只归档开启以来的本群消息，无需 @ 机器人。${info.dailySummaryTime}（${info.dailySummaryTimeZone}）生成本群日报，整理讨论、决定、待办、负责人、风险和疑点。\n` +
    `- @ 待回应：${info.mentionResponseReminderEnabled ? `超过 ${info.mentionResponseTimeoutHours} 小时只提醒一次；本人在本群发消息或对原消息点表情即算回应` : "当前全局未启用"}。\n` +
    `- 群内 @ 机器人说“去催人”检查已到时的 @ 等待；负责人可私聊“去 设计群 催张三，让他跟进设计稿”立即催指定成员。\n` +
    `- 可选：\`/群协作 关联 项目名称\`、\`/群协作 取消关联\`。关联人还须有权管理目标项目；关联不合并消息、日报或权限。\n` +
    `- 本次统计期间没有新的群消息（0 条）时跳过日报，不生成总结、不发送空日报。\n` +
    `- 不读写项目表，不按聊天中的承诺日期自动催办；疑点仅列在日报正文中。\n` +
    `- 关闭后停止归档、日报和催办；已有记录保留。重新开启仅处理重新开启以来的消息，不补催旧 @。`;
}

function resolveTopic(value: string, fallback = true): HelpTopic | undefined {
  for (const [topic, pattern] of TOPIC_ALIASES) {
    if (pattern.test(value)) return topic;
  }
  return fallback ? "overview" : undefined;
}

function normalize(text: string): string {
  return text.trim().replace(/[。！？?！]+$/g, "").replace(/\s+/g, " ");
}

function appendDocumentLink(text: string, url?: string): string {
  return url ? `${text}\n\n[查看完整使用手册](${url})` : text;
}
