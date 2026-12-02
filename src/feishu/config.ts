import { applyOverrides } from '../console/adapter-kit.mjs';
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

loadDotEnv(resolve(process.cwd(), ".env"));
applyOverrides("project");

export interface FeishuRuntimeConfig {
  appId: string;
  appSecret: string;
  appOpenId?: string;
  botMentionNames: string[];
  helpDocumentUrl?: string;
  chatWhitelist: Set<string>;
  projectDataFile: string;
  projectAutoCreate: boolean;
  useDemoTemplate: boolean;
  feishuTemplateSource?: string;
  projectTemplateId: string;
  projectDefaultName: string;
  projectDefaultOwnerId?: string;
  projectUserIdMap: Map<string, string>;
  reminderScannerEnabled: boolean;
  reminderScanIntervalMinutes: number;
  reminderOperatorIds: Set<string>;
  mentionResponseReminderEnabled: boolean;
  mentionResponseTimeoutHours: number;
  mentionResponseScanIntervalMinutes: number;
  mentionResponseDataFile: string;
  dailySummaryEnabled: boolean;
  dailySummaryTime: string;
  dailySummaryTimeZone: string;
  dailySummaryArchiveFile: string;
  dailySummaryRetentionDays: number;
  dailySummaryMaxMessages: number;
  confirmationDataFile: string;
  briefingWebUrl: string;
  deepseekApiKey?: string;
  deepseekBaseUrl: string;
  deepseekModel: string;
  progressExtractionMode: "rules" | "llm" | "hybrid";
  llmTimeoutMs: number;
  generalChatEnabled: boolean;
  generalChatSystemPrompt: string;
  generalChatMaxReplyChars: number;
  qwenApiKey?: string;
  qwenBaseUrl: string;
  qwenVisionModel: string;
}

export const feishuConfig: FeishuRuntimeConfig = {
  appId: env("FEISHU_APP_ID"),
  appSecret: env("FEISHU_APP_SECRET"),
  appOpenId: env("FEISHU_APP_OPEN_ID") || undefined,
  botMentionNames: listEnv("FEISHU_BOT_MENTION_NAMES", ["项目进程管理", "项目进度管理"]),
  helpDocumentUrl: env("HELP_DOCUMENT_URL") || undefined,
  chatWhitelist: new Set(listEnv("FEISHU_CHAT_WHITELIST")),
  projectDataFile: env("PROJECT_DATA_FILE", "./data/feishu-store.json"),
  projectAutoCreate: env("PROJECT_AUTO_CREATE", "false") === "true",
  useDemoTemplate: env("USE_DEMO_TEMPLATE", "false") === "true",
  feishuTemplateSource: env("FEISHU_TEMPLATE_SOURCE") || undefined,
  projectTemplateId: env("PROJECT_TEMPLATE_ID", "default-project-template"),
  projectDefaultName: env("PROJECT_DEFAULT_NAME", "飞书项目进度管理 Agent"),
  projectDefaultOwnerId: env("PROJECT_DEFAULT_OWNER_ID") || undefined,
  projectUserIdMap: mapEnv("PROJECT_USER_ID_MAP"),
  reminderScannerEnabled: env("REMINDER_SCANNER_ENABLED", "true") !== "false",
  reminderScanIntervalMinutes: positiveNumberEnv("REMINDER_SCAN_INTERVAL_MINUTES", 30),
  reminderOperatorIds: new Set(listEnv("REMINDER_OPERATOR_IDS")),
  mentionResponseReminderEnabled: env("MENTION_RESPONSE_REMINDER_ENABLED", "true") !== "false",
  mentionResponseTimeoutHours: positiveNumberEnv("MENTION_RESPONSE_TIMEOUT_HOURS", 4),
  mentionResponseScanIntervalMinutes: positiveNumberEnv("MENTION_RESPONSE_SCAN_INTERVAL_MINUTES", 5),
  mentionResponseDataFile: env("MENTION_RESPONSE_DATA_FILE", "./data/mention-response-reminders.json"),
  dailySummaryEnabled: env("DAILY_SUMMARY_ENABLED", "true") !== "false",
  dailySummaryTime: env("DAILY_SUMMARY_TIME", "18:30"),
  dailySummaryTimeZone: env("DAILY_SUMMARY_TIME_ZONE", "Asia/Shanghai"),
  dailySummaryArchiveFile: env("DAILY_SUMMARY_ARCHIVE_FILE", "./data/message-archive.json"),
  dailySummaryRetentionDays: positiveNumberEnv("DAILY_SUMMARY_RETENTION_DAYS", 30),
  dailySummaryMaxMessages: positiveNumberEnv("DAILY_SUMMARY_MAX_MESSAGES", 300),
  briefingWebUrl: env("BRIEFING_WEB_URL", "https://briefing.auspex-ai.cn"),
  confirmationDataFile: env("CONFIRMATION_DATA_FILE", "./data/confirmations.json"),
  deepseekApiKey: env("DEEPSEEK_API_KEY") || env("DS_API_KEY") || undefined,
  deepseekBaseUrl: env("DEEPSEEK_BASE_URL", "https://api.deepseek.com"),
  deepseekModel: env("DEEPSEEK_MODEL", "deepseek-v4-flash"),
  progressExtractionMode: extractionModeEnv("PROGRESS_EXTRACTION_MODE"),
  llmTimeoutMs: Number(env("LLM_TIMEOUT_MS", "15000")),
  generalChatEnabled: env("GENERAL_CHAT_ENABLED", "true") !== "false",
  generalChatSystemPrompt: env(
    "GENERAL_CHAT_SYSTEM_PROMPT",
    "你是飞书群里的项目进度管理 Agent，同时也是一个通用中文助手。回答要直接、清楚、可执行；如果用户问项目进度相关问题，可以结合你作为项目管理助手的身份给建议；不知道就说明不确定。"
  ),
  generalChatMaxReplyChars: Number(env("GENERAL_CHAT_MAX_REPLY_CHARS", "3500")),
  qwenApiKey: env("QWEN_API_KEY") || env("DASHSCOPE_API_KEY") || undefined,
  qwenBaseUrl: env("QWEN_BASE_URL", "https://dashscope.aliyuncs.com/compatible-mode/v1"),
  qwenVisionModel: env("QWEN_VISION_MODEL", "qwen3.7-plus")
};

export function validateFeishuConfig(config = feishuConfig): void {
  const missing: string[] = [];
  if (!config.appId) missing.push("FEISHU_APP_ID");
  if (!config.appSecret) missing.push("FEISHU_APP_SECRET");
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
  }
}

function env(name: string, fallback = ""): string {
  return process.env[name] || fallback;
}

function listEnv(name: string, fallback: string[] = []): string[] {
  const raw = process.env[name];
  if (!raw) return fallback;
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function mapEnv(name: string): Map<string, string> {
  const map = new Map<string, string>();
  const raw = process.env[name] || "";
  for (const pair of raw.split(";")) {
    const [key, value] = pair.split("=").map((item) => item?.trim());
    if (key && value) map.set(key, value);
  }
  return map;
}

function extractionModeEnv(name: string): "rules" | "llm" | "hybrid" {
  const value = env(name, "hybrid").toLowerCase();
  if (value === "rules" || value === "llm" || value === "hybrid") return value;
  return "hybrid";
}

function positiveNumberEnv(name: string, fallback: number): number {
  const value = Number(env(name, String(fallback)));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function loadDotEnv(path: string): void {
  if (!existsSync(path)) return;
  const text = readFileSync(path, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index < 0) continue;
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim().replace(/^['"]|['"]$/g, "");
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}
