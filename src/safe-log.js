import { publishableUrl } from './public-url.js';
export function redactSensitiveText(value) {
  return String(value || '')
    .replace(/(Authorization\s*[:=]\s*['"]?Bearer\s+)[^\s'",}\]]+/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{16,}/g, '$1[REDACTED]')
    .replace(/((?:app_secret|client_secret|api[_-]?key|access[_-]?token|refresh[_-]?token)\s*[:=]\s*['"]?)[^'",}\s]+/gi, '$1[REDACTED]');
}

export function formatErrorForLog(error) {
  if (!error) return 'Unknown error';
  const name = String(error.name || 'Error');
  const message = redactSensitiveText(error.message || String(error));
  const code = error.code ? ` code=${redactSensitiveText(error.code)}` : '';
  const cause = error.cause?.message
    ? ` cause=${redactSensitiveText(error.cause.message)}`
    : '';
  return `${name}: ${message}${code}${cause}`.slice(0, 1200);
}

export function classifyReportFailure(error) {
  if (error?.stage === 'safety') return { kind: 'safety', label: '报告包含疑似密钥', description: '已阻止保存新报告和发送，请核查生成来源' };
  if (error?.stage === 'evidence') return { kind: 'evidence', label: '原文证据采集不足', description: '原文或日期暂时无法核验，恢复后自动重试' };
  if (error?.stage === 'quality') return { kind: 'quality', label: '内容质量校验未通过', description: '原文摘录、分类或日期未通过校验' };
  if (error?.stage === 'search' && [400, 401, 403, 432].includes(error.status)) return { kind: 'search_auth', label: '检索配置或额度异常', description: `搜索接口返回 HTTP ${error.status}` };
  if (error?.stage === 'search' && error.status === 429) return { kind: 'search_rate', label: '检索被限流', description: '按服务要求延后重试' };
  if (error?.stage === 'search') return { kind: 'search', label: '检索连接失败', description: '检索线路暂时不可用' };
  if (error?.stage === 'delivery_uncertain') return { kind: 'delivery_uncertain', label: '投递结果待核对', description: '为避免重复发送，暂停自动重发' };
  const text = [
    error?.name,
    error?.message,
    error?.code,
    error?.cause?.message,
    error?.cause?.code,
    error?.config?.url,
  ].filter(Boolean).join(' ');

  if (/消费日报质量校验失败|检索材料之外的来源链接|自媒体安全校验失败/.test(text)) {
    return {
      kind: 'quality',
      label: '内容质量校验未通过',
      description: '模型输出存在来源重复、链接不匹配或事实安全问题',
    };
  }
  if (/搜索接口|检索请求|Tavily|api\.tavily\.com/i.test(text)) {
    return {
      kind: 'search',
      label: 'Tavily 检索失败',
      description: '搜索请求超时或所有检索请求均未成功',
    };
  }
  if (/LLM request failed|模型服务|Content Exists Risk|api\.deepseek\.com/i.test(text)) {
    return {
      kind: 'llm',
      label: '模型生成失败',
      description: '模型接口拒绝、超时或暂时不可用',
    };
  }
  if (/open\.feishu\.cn|飞书|im\/v1\/messages/i.test(text)) {
    return {
      kind: 'feishu',
      label: '飞书发送失败',
      description: '日报已生成，但飞书消息接口未成功发送',
    };
  }
  if (/ECONNRESET|ETIMEDOUT|TimeoutError|socket hang up|TLS/i.test(text)) {
    return {
      kind: 'network',
      label: '网络连接失败',
      description: '外部服务连接被重置或请求超时',
    };
  }
  return {
    kind: 'unknown',
    label: '未知生成错误',
    description: '生成流程遇到未分类异常',
  };
}

export function summarizeReportFailures(errors) {
  const groups = new Map();
  for (const error of errors || []) {
    const failure = classifyReportFailure(error);
    const current = groups.get(failure.kind) || { ...failure, count: 0 };
    current.count += 1;
    groups.set(failure.kind, current);
  }
  if (!groups.size) return '未知生成错误';
  return [...groups.values()]
    .map((failure) => `${failure.label}×${failure.count}（${failure.description}）`)
    .join('；');
}

// Model output (Codex with web search runs with a read-only sandbox, which still
// permits reading local files) is the last thing between a prompt injection and
// a Feishu group. Refuse to publish text that contains a configured secret.
const SECRET_ENV_KEY = /(?:SECRET|TOKEN|PASSWORD|API_KEY|APP_KEY|ACCESS_KEY|PRIVATE)/i;
export function findLeakedSecretKeys(text, env = process.env) {
  const haystack = String(text || '');
  const leaked = [];
  for (const [key, value] of Object.entries(env)) {
    if (SECRET_ENV_KEY.test(key) && typeof value === 'string' && value.length >= 8 && haystack.includes(value)) leaked.push(key);
  }
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(haystack)) leaked.push('PEM_PRIVATE_KEY');
  return leaked;
}
export function assertNoSecrets(text, env = process.env) {
  const leaked = findLeakedSecretKeys(text, env);
  if (!leaked.length) return;
  const error = new Error(`报告包含疑似密钥（${leaked.join(', ')}），已阻止发送`);
  error.stage = 'safety';
  error.definiteFailure = true;
  throw error;
}

export function sanitizeReportUrls(text) {
  return String(text || '').replace(/https?:\/\/[^\s<>"\]）】]+/g, value => {
    const suffix = value.match(/[),.;!?。，；！？]+$/)?.[0] || '';
    const url = suffix ? value.slice(0, -suffix.length) : value;
    return publishableUrl(url) + suffix;
  });
}
export function prepareReportForDelivery(report) {
  assertNoSecrets(report);
  return sanitizeReportUrls(report);
}
