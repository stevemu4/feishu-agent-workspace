import 'dotenv/config';
import { applyOverrides } from './console/adapter-kit.mjs';
applyOverrides('contract');

function listFromEnv(value) {
  return (value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function chatNotifyMapFromEnv(value) {
  const map = new Map();
  (value || '')
    .split(';')
    .map((item) => item.trim())
    .filter(Boolean)
    .forEach((item) => {
      const [chatId, ids] = item.split('=');
      const openIds = listFromEnv(ids);
      if (chatId && openIds.length) {
        map.set(chatId.trim(), openIds);
      }
    });
  return map;
}

export const config = {
  feishu: {
    appId: process.env.FEISHU_APP_ID,
    appSecret: process.env.FEISHU_APP_SECRET,
    appOpenId: process.env.FEISHU_APP_OPEN_ID,
    botMentionNames: listFromEnv(process.env.FEISHU_BOT_MENTION_NAMES || '合同汇报助手,合同审阅助手'),
    notifyOpenIds: listFromEnv(process.env.FEISHU_NOTIFY_OPEN_IDS),
    chatNotifyOpenIds: chatNotifyMapFromEnv(process.env.FEISHU_CHAT_NOTIFY_OPEN_IDS),
    chatWhitelist: new Set(listFromEnv(process.env.FEISHU_CHAT_WHITELIST))
  },
  llm: {
    baseUrl: process.env.LLM_BASE_URL || 'https://api.deepseek.com',
    apiKey: process.env.LLM_API_KEY,
    model: process.env.LLM_MODEL || 'deepseek-v4-flash',
    thinking: process.env.LLM_THINKING || 'disabled'
  },
  bitable: {
    appToken: process.env.BITABLE_APP_TOKEN,
    tableId: process.env.BITABLE_TABLE_ID
  },
  runtime: {
    maxContentChars: Number(process.env.MAX_CONTENT_CHARS || 180000),
    maxFileBytes: Number(process.env.MAX_FILE_BYTES || 20 * 1024 * 1024),
    maxConcurrentReviews: Number(process.env.MAX_CONCURRENT_REVIEWS || 2),
    llmTimeoutMs: Number(process.env.LLM_TIMEOUT_MS || 90000),
    llmRetries: Number(process.env.LLM_RETRIES || 2)
  }
};

export function validateConfig() {
  const missing = [];
  if (!config.feishu.appId) missing.push('FEISHU_APP_ID');
  if (!config.feishu.appSecret) missing.push('FEISHU_APP_SECRET');
  if (!config.llm.apiKey) missing.push('LLM_API_KEY');
  if (!['enabled', 'disabled'].includes(config.llm.thinking)) {
    throw new Error('LLM_THINKING must be enabled or disabled');
  }

  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
}

export function hasBitableConfig() {
  return Boolean(config.bitable.appToken && config.bitable.tableId);
}
