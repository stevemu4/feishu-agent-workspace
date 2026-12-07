import { prepareReportForDelivery } from './safe-log.js';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export function atomicJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temp, file);
}
export const jobId = (kind, date, type, target) => `${kind}:${date}:${createHash('sha256').update(`${type}:${target}`).digest('hex').slice(0, 16)}`;
export const deliveryUuid = (id) => createHash('sha256').update(id).digest('hex').slice(0, 32);
export const beijingDate = (now = Date.now()) => new Date(now + 8 * 3600000).toISOString().slice(0, 10);
export const shiftDate = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

export function dailyDeliveryDeadline(reportDate) {
  return Date.parse(`${shiftDate(reportDate, 1)}T12:00:00+08:00`);
}

export function dueReports(now, hour, minute, kind) {
  const today = beijingDate(now);
  const cutoff = Date.parse(`${today}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+08:00`);
  if (kind === 'self-media') return now >= cutoff ? [today] : [];
  const date = shiftDate(today, -1);
  return now >= cutoff && now < dailyDeliveryDeadline(date) ? [date] : [];
}

// Run on startup and scheduler ticks, so old retry records cannot survive a restart.
export function expireDailyJobs(ledger) {
  let expired = 0;
  for (const [id, job] of Object.entries(ledger.load().jobs)) {
    if (job.kind !== 'daily' || !job.date || ['sent', 'expired', 'needs_review'].includes(job.status)) continue;
    const unlock = ledger.lock(id);
    if (!unlock) continue;
    try {
      const current = ledger.get(id);
      if (['sent', 'expired', 'needs_review'].includes(current.status)) continue;
      const expiresAt = Math.min(current.expiresAt || Infinity, dailyDeliveryDeadline(current.date));
      if (ledger.now() >= expiresAt) {
        ledger.update(id, { expiresAt, status: 'expired', nextAttemptAt: 0, expiryReason: 'daily_noon_cutoff' });
        expired++;
      } else if (current.expiresAt !== expiresAt) ledger.update(id, { expiresAt });
    } finally { unlock(); }
  }
  return expired;
}

export class JobLedger {
  constructor(file, { now = Date.now } = {}) { this.file = file; this.now = now; }
  load() {
    if (!fs.existsSync(this.file)) return { version: 1, jobs: {} };
    const state = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    if (state.version !== 1 || !state.jobs || typeof state.jobs !== 'object') throw new Error('任务账本损坏，停止自动发送');
    return state;
  }
  get(id) { return this.load().jobs[id]; }
  update(id, values) {
    const state = this.load();
    state.jobs[id] = { ...state.jobs[id], ...values, updatedAt: this.now() };
    // Keep sufficient delivery history while bounding the ledger.
    for (const [key, item] of Object.entries(state.jobs)) {
      if (['sent', 'expired'].includes(item.status) && item.updatedAt < this.now() - 90 * 86400000) delete state.jobs[key];
    }
    atomicJson(this.file, state);
    return state.jobs[id];
  }
  ensure(id, values) { return this.get(id) || this.update(id, { ...values, status: 'pending', attempts: 0, nextAttemptAt: 0, uuid: deliveryUuid(id) }); }
  seedSent(id) {
    const [kind, date] = id.split(':');
    const current = this.get(id);
    if (!current) this.update(id, { kind, date, status: 'sent', imported: true, importedAt: this.now() });
    else if (current.imported && !current.date) this.update(id, { kind, date, deliveredAt: null, importedAt: current.updatedAt });
  }
  lock(id) {
    const dir = `${this.file}.locks`;
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${deliveryUuid(id)}.json`);
    try {
      const fd = fs.openSync(file, 'wx', 0o600);
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid })); fs.closeSync(fd);
      return () => fs.unlinkSync(file);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let owner;
      try { owner = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
      try { process.kill(owner.pid, 0); return null; }
      catch (check) {
        if (check.code !== 'ESRCH') return null;
        fs.unlinkSync(file);
        return this.lock(id);
      }
    }
  }
}

export async function processJob(ledger, id, { generate, send, onFailure = () => {}, now = ledger.now, manual = false, requestId }) {
  const unlock = ledger.lock(id);
  if (!unlock) return 'busy';
  try {
    let state = ledger.get(id);
    if (state?.status === 'sent') return 'already_sent';
    if (!state || state.status === 'needs_review') return state?.status;
    if (manual && !state.sendingAt) state = ledger.update(id, {status:'pending',expiresAt:now()+30*60000,nextAttemptAt:0,consoleRequestId:requestId});
    if (state.status === 'expired') return 'expired';
    if (!manual && state.kind === 'daily' && state.date) {
      const expiresAt = Math.min(state.expiresAt || Infinity, dailyDeliveryDeadline(state.date));
      if (state.expiresAt !== expiresAt) state = ledger.update(id, { expiresAt });
    }
    const expireIfDue = () => {
      if (!state.expiresAt || now() < state.expiresAt) return false;
      ledger.update(id, { status: 'expired', nextAttemptAt: 0 });
      return true;
    };
    if (expireIfDue()) return 'expired';
    if (state.nextAttemptAt > now()) return 'waiting';
    // Feishu UUID deduplication has a bounded window. Never blindly resend an
    // uncertain delivery beyond it, including after a crash or long sleep.
    if (state.sendingAt && now() - state.sendingAt >= 50 * 60000) {
      ledger.update(id, { status: 'needs_review', error: '发送结果不确定且已超出去重安全窗口' });
      await onFailure({ stage: 'delivery_uncertain' }, ledger.get(id));
      return 'needs_review';
    }
    ledger.update(id, { attempts: (state.attempts || 0) + 1, status: state.report ? 'ready' : 'generating' });
    try {
      if (!state.report) {
        const report = prepareReportForDelivery(await generate());
        if (!report?.trim()) throw new Error('日报正文为空');
        state = ledger.update(id, { report, status: 'ready' });
      }
      // Generation or laptop sleep may cross noon; check again immediately before sending.
      if (expireIfDue()) return 'expired';
      state = ledger.update(id, { status: 'sending', sendingAt: state.sendingAt || now() });
      const messageId = await send(state.report, state.uuid);
      if (!messageId) throw new Error('飞书未返回 message_id，发送结果不确定');
      ledger.update(id, { status: 'sent', messageId, deliveredAt: now(), error: null });
      return 'sent';
    } catch (error) {
      state = ledger.get(id);
      if (expireIfDue()) return 'expired';
      if (error.definiteFailure) state = ledger.update(id, { sendingAt: null });
      const permanent = [400, 401, 403, 432].includes(error.status);
      const delays = [5, 15, 30, 60, 120, 180, 240, 360];
      const delayMs = state.sendingAt ? 5 * 60000 : Math.max(error.retryAfterMs || 0, (permanent ? 360 : delays[Math.min(state.attempts - 1, delays.length - 1)]) * 60000);
      const next = ledger.update(id, { status: state.sendingAt ? 'delivery_uncertain' : 'retry_pending', nextAttemptAt: now() + delayMs, error: { stage: error.stage || (state.sendingAt ? 'delivery' : 'generation'), status: error.status, name: error.name } });
      await onFailure(error, next);
      return next.status;
    }
  } finally { unlock(); }
}
