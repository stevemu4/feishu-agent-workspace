import { meterFetch } from './usage.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { formatErrorForLog } from './safe-log.js';

const context = new AsyncLocalStorage();
const nativeFetch = globalThis.fetch;
export const taskSignal = () => context.getStore()?.signal;

export function logEvent(event, fields = {}) {
  console.log(JSON.stringify({ time: new Date().toISOString(), beijingTime: new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }), ...context.getStore()?.meta, event, ...fields }));
}

export async function withTaskBudget(meta, timeoutMs, action) {
  const signal = AbortSignal.timeout(timeoutMs);
  return context.run({ signal, meta }, async () => {
    const start = Date.now();
    logEvent('task_start');
    try { return await action(signal); }
    finally { logEvent('task_end', { elapsedMs: Date.now() - start, timedOut: signal.aborted }); }
  });
}

export async function taskFetch(url, options = {}) {
  const signals = [taskSignal(), options.signal].filter(Boolean);
  const signal = signals.length ? AbortSignal.any(signals) : AbortSignal.timeout(20000);
  signal.throwIfAborted();
  return meterFetch(nativeFetch, url, { ...options, signal });
}

export async function taskSleep(ms) {
  await delay(ms, undefined, { signal: taskSignal() });
}

export class ServiceError extends Error {
  constructor(stage, message, { status, retryAfterMs = 0, cause } = {}) {
    super(message, { cause });
    this.stage = stage;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export class SearchClient {
  constructor({ apiKey, fetchImpl = taskFetch, now = Date.now, sleep = taskSleep } = {}) {
    Object.assign(this, { apiKey, fetchImpl, now, sleep });
    this.failures = 0;
    this.openUntil = 0;
  }
  async search(body) {
    if (this.now() < this.openUntil) throw new ServiceError('search', '搜索线路冷却中', { retryAfterMs: this.openUntil - this.now() });
    let lastError;
    for (let attempt = 1; attempt <= 2; attempt++) {
      taskSignal()?.throwIfAborted();
      const started = this.now();
      try {
        const response = await this.fetchImpl('https://api.tavily.com/search', {
          method: 'POST', headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body), signal: AbortSignal.timeout(12000),
        });
        if (!response.ok) {
          const raw = response.headers?.get('retry-after');
          const retryAfterMs = raw ? (Number.isFinite(Number(raw)) ? Number(raw) * 1000 : Math.max(0, Date.parse(raw) - this.now())) : 0;
          throw new ServiceError('search', `搜索接口 HTTP ${response.status}`, { status: response.status, retryAfterMs });
        }
        const data = await response.json();
        if (!Array.isArray(data.results)) throw new ServiceError('search', '搜索响应缺少 results');
        this.failures = 0;
        logEvent('search_ok', { attempt, count: data.results.length, elapsedMs: this.now() - started });
        return data.results;
      } catch (error) {
        taskSignal()?.throwIfAborted();
        lastError = error instanceof ServiceError ? error : new ServiceError('search', '搜索连接失败', { cause: error });
        this.failures++;
        logEvent('search_failed', { attempt, status: lastError.status, elapsedMs: this.now() - started, error: formatErrorForLog(lastError) });
        const permanent = [400, 401, 403, 432].includes(lastError.status);
        if (permanent || lastError.status === 429 || this.failures >= 3) {
          this.openUntil = this.now() + Math.max(lastError.retryAfterMs || 0, permanent ? 6 * 3600000 : 120000);
          break;
        }
        if (attempt < 2) await this.sleep(700);
      }
    }
    throw lastError;
  }
}
