export class TtlDedupCache {
  constructor({ ttlMs = 60 * 60 * 1000, maxSize = 5000 } = {}) {
    this.ttlMs = ttlMs;
    this.maxSize = maxSize;
    this.items = new Map();
  }

  seen(key) {
    const now = Date.now();
    this.prune(now);
    if (this.items.has(key)) return true;
    this.items.set(key, now + this.ttlMs);
    if (this.items.size > this.maxSize) this.prune(now, true);
    return false;
  }

  forget(key) {
    this.items.delete(key);
  }

  prune(now = Date.now(), force = false) {
    for (const [key, expiresAt] of this.items) {
      if (force || expiresAt <= now) {
        this.items.delete(key);
      }
      if (force && this.items.size <= Math.floor(this.maxSize * 0.8)) break;
    }
  }
}
