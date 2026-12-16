import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const OUTCOMES = new Set(['delivered', 'help', 'ignored', 'unparsed', 'failed_notified', 'failure']);
const FINAL = new Set(['done', 'failed', 'needs_review']);
const WINDOW_MS = 50 * 60_000;
function needsReview() {
  return Object.assign(new Error('任务外部写入结果需要人工核验，停止自动重放'), { needsReview: true });
}

// One process owns this directory. Persist admission before acknowledging the
// event; checkpoint model results and outbound payloads before external writes.
export class ReviewQueue {
  constructor({ directory, handler, concurrency = 2, maxPending = 100, now = Date.now, onError = () => {} }) {
    Object.assign(this, { directory, handler, concurrency, maxPending, now, onError });
    this.active = new Set();
    this.jobs = new Map();
    this.paused = false;
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    for (const name of fs.readdirSync(directory).filter(n => n.endsWith('.json'))) {
      const job = JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'));
      if (job.version !== 1 || !job.id || !job.event || !job.steps || !['pending', 'running', ...FINAL].includes(job.status)) throw new Error('合同任务账本损坏');
      // Retain dedupe tombstones for 30 days; retain unresolved jobs for review.
      if (!job.archive?.degraded && ['done', 'failed'].includes(job.status) && this.now() - job.updatedAt > 30 * 86400000) {
        fs.unlinkSync(path.join(directory, name));
      } else this.jobs.set(job.id, job);
    }
  }

  confirmArchive(previous, archive) {
    if (this.jobs.get(previous.id)!==previous || !previous.archive?.degraded) throw Error('归档回执已更改');
    const next = {...previous,archive};
    this.persist(next,true);
    this.jobs.set(previous.id,next);
  }

  persist(job, preserveTime = false) {
    try {
    const file = path.join(this.directory, createHash('sha256').update(job.id).digest('hex') + '.json');
    const temp = file + '.tmp';
    if (!preserveTime) job.updatedAt = this.now();
    const fd = fs.openSync(temp, 'w', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(job)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
    } catch (error) { error.needsReview = true; throw error; }
  }

  enqueue(event) {
    const id = event.message.message_id;
    if (this.jobs.has(id)) return false;
    if (this.paused || [...this.jobs.values()].filter(j => !FINAL.has(j.status)).length >= this.maxPending) throw new Error('合同审阅队列已满或正在停止，请稍后重试');
    const job = { version: 1, id, createdAt: this.now(), event, status: 'pending', steps: {}, attempts: 0 };
    this.persist(job); // A failed write must reject the WS event, not acknowledge it.
    this.jobs.set(id, job);
    this.kick();
    return true;
  }

  context(job) {
    return {
      step: async (name, action) => {
        if (job.steps[name]?.done) return job.steps[name].value;
        const value = await action();
        job.steps[name] = { done: true, value };
        this.persist(job);
        return value;
      },
      send: async (name, payload, action) => {
        let step = job.steps[name];
        if (step?.done) return step.value;
        if (step?.startedAt !== undefined && this.now() - step.startedAt >= WINDOW_MS) throw needsReview();
        if (!step) {
          step = job.steps[name] = { startedAt: this.now(), payload };
          this.persist(job);
        }
        let value;
        try { value = await action(step.payload); }
        catch (error) { error.needsReview = true; throw error; }
        step.done = true; step.value = value;
        this.persist(job);
        return value;
      },
      once: async (name, action) => {
        const step = job.steps[name];
        if (step?.done) return step.value;
        if (step) throw needsReview(); // Non-idempotent record writes must not replay blindly.
        job.steps[name] = { startedAt: this.now() }; this.persist(job);
        let value;
        try { value = await action(); } catch (error) { error.needsReview = true; throw error; }
        job.steps[name] = { done: true, value }; this.persist(job);
        return value;
      }
    };
  }

  kick() {
    if (this.paused) return;
    for (const job of this.jobs.values()) {
      if (this.active.size >= this.concurrency) break;
      if (FINAL.has(job.status) || this.active.has(job.id)) continue;
      this.active.add(job.id);
      // Leave this turn free to acknowledge the already persisted event.
      Promise.resolve().then(async () => {
        try {
          if (job.attempts >= 3) throw needsReview();
          job.attempts++; job.status = 'running'; this.persist(job);
          const result = await this.handler(job.event, this.context(job));
          if (OUTCOMES.has(result?.outcome)) job.outcome = result.outcome;
          // Keep the receipt and status, never a copy of the input or summary.
          if (result?.archive) job.archive = result.archive;
          if (job.steps.card?.value) job.deliveryId = job.steps.card.value;
          job.status = 'done';
          // Finished tombstones need no contract text or source event payload.
          job.event = {}; job.steps = {};
          this.persist(job);
        } catch (error) {
          if (error.publicMessage) job.publicMessage = error.publicMessage;
          job.status = error.needsReview ? 'needs_review' : 'failed';
          try { this.persist(job); } catch (storageError) { this.onError(storageError, job.id); }
          this.onError(error, job.id);
        } finally {
          this.active.delete(job.id); this.kick();
        }
      });
    }
  }

  stop() { this.paused = true; }
}
