import { assertConsumerReportQuality } from './safety.js';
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

// A deadline ends automatic work, never the obligation to verify a missing receipt.
export function needsVerification(job) {
  return job.status === 'needs_review' || job.status === 'delivery_uncertain' ||
    (job.status === 'expired' && !!job.sendingAt);
}

function stopDelivery(ledger, id, job, expiresAt) {
  const unknown = job.sendingAt || needsVerification(job);
  const status = unknown ? 'needs_review' : 'expired';
  ledger.update(id, {
    status, expiresAt, missed: !unknown && job.kind === 'daily' && job.attempts > 0, nextAttemptAt: 0, autoRetryStoppedAt: ledger.now(),
    expiryReason: job.date && expiresAt === dailyDeliveryDeadline(job.date) ? 'daily_noon_cutoff' : 'delivery_deadline',
  });
  return status;
}

function terminal(job) {
  return ['sent', 'needs_review', 'not_received'].includes(job.status) ||
    (job.status === 'expired' && !job.sendingAt);
}

export function expireDailyJobs(ledger) {
  let expired = 0;
  for (const [id, job] of Object.entries(ledger.load().jobs)) {
    if (job.kind !== 'daily' || !job.date || terminal(job)) continue;
    const unlock = ledger.lock(id);
    if (!unlock) continue;
    try {
      const current = ledger.get(id);
      if (!current || terminal(current)) continue;
      const expiresAt = Math.min(current.expiresAt || Infinity, dailyDeliveryDeadline(current.date));
      if (ledger.now() >= expiresAt || current.status === 'expired') {
        stopDelivery(ledger, id, current, expiresAt);
        expired++;
      } else if (current.expiresAt !== expiresAt) ledger.update(id, { expiresAt });
    } finally { unlock(); }
  }
  return expired;
}

// Record the operator's finding, not an invented platform delivery time.
// Even a confirmed miss remains terminal until a separate manual send.
export class ReviewError extends Error {}
export function reconcileDailyJob(ledger, id, { outcome, messageId, requestId }) {
  const unlock = ledger.lock(id);
  if (!unlock) throw new ReviewError('任务处理中，稍后核验');
  try {
    const job = ledger.get(id);
    if (job?.kind !== 'daily' || (!needsVerification(job) && !job.missed)) throw new ReviewError('任务不在待核验状态，请刷新');
    if (!['received','not_received'].includes(outcome)) throw new ReviewError('请明确选择核验结果');
    if (outcome === 'received' && !/^[A-Za-z0-9_-]{1,128}$/.test(messageId || '')) {
      throw new ReviewError('请填写飞书消息编号');
    }
    if (outcome === 'not_received' && messageId) throw new ReviewError('未收到消息时请留空消息编号');
    const review = { outcome, requestId, checkedAt: ledger.now(), sendingAt: job.sendingAt || null };
    return ledger.update(id, {
      status: outcome === 'received' ? 'sent' : 'not_received',
      messageId: messageId || null, missed:false,deliveryBlocked:false,nextAttemptAt: 0, sendingAt: null, review,
    });
  } finally { unlock(); }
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
      if (['sent', 'expired', 'not_received'].includes(item.status) && !needsVerification(item) && item.updatedAt < this.now() - 90 * 86400000) delete state.jobs[key];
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

export async function processJob(ledger, id, { generate, send, onFailure = () => {}, now = ledger.now, manual = false, requestId, initial, approvedBody }) {
  const unlock = ledger.lock(id);
  if (!unlock) return 'busy';
  try {
    let state = ledger.get(id);
    if (state?.status === 'sent') return 'already_sent';
    if (state?.status === 'needs_review') return state.status;
    if (manual && state && (state.sendingAt || needsVerification(state))) return 'needs_review';
    // Resolve the approval under the same lock as scheduled delivery. Never create
    // a job for an invalid preview, and never regenerate an approved text.
    if (approvedBody) {
      const report = prepareReportForDelivery(approvedBody());
      if (!report.trim() || (state?.report && prepareReportForDelivery(state.report) !== report)) return 'preview_required';
      if (state && !state.report) state = ledger.update(id, {report});
      if (!state && initial) state = ledger.ensure(id, {...initial,report});
    }
    if (!state && initial) state = ledger.ensure(id, initial);
    if (!state) return;
    if (state.status === 'expired' && state.sendingAt && state.kind === 'daily') {
      return stopDelivery(ledger, id, state, state.expiresAt || dailyDeliveryDeadline(state.date));
    }
    if (manual) {
      // A verified miss requires a new idempotency key for this explicit delivery.
      const uuid = state.status === 'not_received' ? deliveryUuid(id + ':' + state.review.requestId) : state.uuid;
      state = ledger.update(id, { status:'pending', uuid, expiresAt:now()+30*60000, nextAttemptAt:0, manualRequestId:requestId });
    }
    if (state.status === 'not_received') return state.status;
    if (state.status === 'expired') return 'expired';
    if (!manual && state.kind === 'daily' && state.date) {
      const expiresAt = Math.min(state.expiresAt || Infinity, dailyDeliveryDeadline(state.date));
      if (state.expiresAt !== expiresAt) state = ledger.update(id, { expiresAt });
    }
    const expireIfDue = () => {
      if (!state.expiresAt || now() < state.expiresAt) return false;
      if (state.kind === 'daily' && state.date) return stopDelivery(ledger, id, state, state.expiresAt);
      ledger.update(id, { status: 'expired', nextAttemptAt: 0 });
      return 'expired';
    };
    const stopped = expireIfDue();
    if (stopped) return stopped;
    if (state.nextAttemptAt > now()) return 'waiting';
    // Feishu UUID deduplication has a bounded window. Never blindly resend an
    // uncertain delivery beyond it, including after a crash or long sleep.
    if (state.sendingAt && now() - state.sendingAt >= 50 * 60000) {
      ledger.update(id, { status: 'needs_review', error: '发送结果不确定且已超出去重安全窗口' });
      await onFailure({ stage: 'delivery_uncertain' }, ledger.get(id));
      return 'needs_review';
    }
    const previousSend = state.sendingAt;
    ledger.update(id, { attempts: (state.attempts || 0) + 1, status: state.report ? 'ready' : 'generating' });
    try {
      if (!state.report) {
        const report = prepareReportForDelivery(await generate());
        if (!report?.trim()) throw new Error('日报正文为空');
        state = ledger.update(id, { report, status: 'ready' });
      }
      // Recheck stored retries before marking a delivery attempt or calling Feishu.
      if (state.kind === 'daily') {
        try { assertConsumerReportQuality(state.report, state.date); }
        catch (error) { error.stage = 'quality'; throw error; }
      }
      // Generation or laptop sleep may cross noon; check again immediately before sending.
      const stopped = expireIfDue();
      if (stopped) return stopped;
      state = ledger.update(id, { status: 'sending', sendingAt: state.sendingAt || now() });
      const messageId = await send(state.report, state.uuid);
      if (!messageId) throw new Error('飞书未返回 message_id，发送结果不确定');
      ledger.update(id, { status: 'sent', messageId, deliveredAt: now(), error: null, deliveryBlocked:false, missed:false });
      return 'sent';
    } catch (error) {
      state = ledger.get(id);
      if (error.definiteFailure && !previousSend) state = ledger.update(id, { sendingAt: null });
      const stopped = expireIfDue();
      if (stopped) return stopped;
      const permanent = [400, 401, 403, 432].includes(error.status);
      const delays = [5, 15, 30, 60, 120, 180, 240, 360];
      const deliveryBlocked = state.kind === 'daily' && !!error.definiteFailure && !state.sendingAt;
      const delayMs = state.sendingAt ? 5 * 60000 : Math.max(error.retryAfterMs || 0, (permanent && !deliveryBlocked ? 360 : delays[Math.min(state.attempts - 1, delays.length - 1)]) * 60000);
      const next = ledger.update(id, { status: state.sendingAt ? 'delivery_uncertain' : 'retry_pending', deliveryBlocked: deliveryBlocked || (state.kind==='daily' && now()+delayMs>=state.expiresAt), nextAttemptAt: now() + delayMs, error: { stage: error.stage || (state.sendingAt || error.definiteFailure ? 'delivery' : 'generation'), status: error.status, name: error.name } });
      await onFailure(error, next);
      return next.status;
    }
  } finally { unlock(); }
}
