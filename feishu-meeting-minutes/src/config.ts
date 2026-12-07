import { applyOverrides } from './console/adapter-kit.mjs';
import { readFileSync, existsSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { resolve } from 'node:path';
export interface Config {
  appId: string;
  appSecret: string;
  operators: string[];
  chats: string[];
  privateTargetChatId?: string;
  privateReplyOnly: boolean;
  messageFormat: 'interactive' | 'text';
  apiKey: string;
  baseUrl: string;
  model: string;
  llmTimeoutMs: number;
  maxSourceChars: number;
  dataDir: string;
}
export function loadConfig(root = process.cwd()): Config {
  const file = resolve(root, '.env');
  const own = existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {};
  applyOverrides('meeting',resolve(root,'data/console-config.json'));
  const env = { ...own, ...process.env };
  const modelFile = env.MODEL_ENV_FILE ? resolve(root, env.MODEL_ENV_FILE) : '';
  const shared = modelFile ? parseEnv(readFileSync(modelFile, 'utf8')) : {};
  const list = (s = '') =>
    s
      .split(',')
      .map(x => x.trim())
      .filter(Boolean);
  const number = (s: string | undefined, fallback: number, min: number, max: number) => {
    const value = s ? Number(s) : fallback;
    if (!Number.isInteger(value) || value < min || value > max) throw new Error('数值配置不在允许范围内');
    return value;
  };
  const config = {
    appId: env.FEISHU_APP_ID || '',
    appSecret: env.FEISHU_APP_SECRET || '',
    operators: list(env.OPERATOR_OPEN_IDS),
    chats: list(env.ALLOWED_CHAT_IDS),
    privateTargetChatId: env.PRIVATE_TARGET_CHAT_ID || undefined,
    privateReplyOnly: env.PRIVATE_REPLY_ONLY === 'true',
    messageFormat: (env.MESSAGE_FORMAT || 'text') as 'interactive' | 'text',
    apiKey: env.DEEPSEEK_API_KEY || shared.DEEPSEEK_API_KEY || shared.DS_API_KEY || '',
    baseUrl: env.DEEPSEEK_BASE_URL || shared.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',
    model: env.DEEPSEEK_MODEL || shared.DEEPSEEK_MODEL || 'deepseek-v4-flash',
    llmTimeoutMs: number(env.LLM_TIMEOUT_MS, 120000, 1000, 300000),
    maxSourceChars: number(env.MAX_SOURCE_CHARS, 180000, 1000, 500000),
    dataDir: resolve(root, env.DATA_DIR || 'data'),
  };
  if (!/^https:\/\//.test(config.baseUrl)) throw new Error('模型接口必须使用 HTTPS');
  if (config.operators.some(x => !/^ou_[a-zA-Z0-9]+$/.test(x))) throw new Error('OPERATOR_OPEN_IDS 必须填写 open_id');
  if (config.chats.some(x => !/^oc_[a-zA-Z0-9]+$/.test(x))) throw new Error('ALLOWED_CHAT_IDS 必须填写 chat_id');
  if (
    config.privateTargetChatId &&
    (!/^oc_[a-zA-Z0-9]+$/.test(config.privateTargetChatId) || !config.chats.includes(config.privateTargetChatId))
  )
    throw new Error('PRIVATE_TARGET_CHAT_ID 必须是 ALLOWED_CHAT_IDS 中的群');
  if (env.PRIVATE_REPLY_ONLY && !['true', 'false'].includes(env.PRIVATE_REPLY_ONLY))
    throw new Error('PRIVATE_REPLY_ONLY 必须为 true 或 false');
  if (config.privateReplyOnly && !config.privateTargetChatId)
    throw new Error('私聊测试需要 PRIVATE_TARGET_CHAT_ID 作为周会和成员参考群');
  if (!['interactive', 'text'].includes(config.messageFormat))
    throw new Error('MESSAGE_FORMAT 必须为 text 或 interactive');
  return config;
}
export function missingConfig(c: Config): string[] {
  return [
    !c.appId && 'FEISHU_APP_ID',
    !c.appSecret && 'FEISHU_APP_SECRET',
    !c.operators.length && 'OPERATOR_OPEN_IDS',
    !c.chats.length && 'ALLOWED_CHAT_IDS',
    !c.apiKey && 'DEEPSEEK_API_KEY 或 MODEL_ENV_FILE',
  ].filter(Boolean) as string[];
}
