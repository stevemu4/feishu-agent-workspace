export class AsyncLimiter {
  constructor(maxConcurrent = 2) {
    this.maxConcurrent = Math.max(1, Number(maxConcurrent) || 1);
    this.active = 0;
    this.queue = [];
  }

  async run(action) {
    if (this.active >= this.maxConcurrent) {
      // The releasing task hands its slot straight to us (see below), so
      // `active` is already counted when this promise resolves.
      await new Promise((resolve) => this.queue.push(resolve));
    } else {
      this.active += 1;
    }
    try {
      return await action();
    } finally {
      const next = this.queue.shift();
      // Previously the slot was freed and the waiter re-acquired it a microtask
      // later; a new caller arriving in between could push concurrency past the
      // limit. Transfer the slot instead of releasing it.
      if (next) next();
      else this.active -= 1;
    }
  }
}
