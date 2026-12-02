import { mkdir, readFile, rename, writeFile, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import type { ConfirmationItem, ConfirmationCommand } from "../core/confirmation.ts";

export interface ConfirmationState {
  version: 1;
  items: Record<string, ConfirmationItem>;
  cards: Record<string, { itemId: string; chatId: string; actorId?: string; revision: number; createdAt: string }>;
  requests: Record<string, { command: ConfirmationCommand; actorId: string; chatId: string; direct: boolean; status: "queued" | "running" | "done"; createdAt: string }>;
}
export class FileConfirmationStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(privatePath: string) { this.filePath = privatePath; }
  private readonly filePath: string;
  private exclusive<T>(action: () => Promise<T>): Promise<T> {
    const task = this.queue.then(action, action); this.queue = task.catch(() => undefined); return task;
  }
  private async read(): Promise<ConfirmationState> {
    try {
      const state = JSON.parse(await readFile(this.filePath, "utf8"));
      if (state?.version !== 1 || !state.items || !state.cards || !state.requests || [state.items,state.cards,state.requests].some(x=>typeof x!=="object" || Array.isArray(x))) throw new Error("待确认存储格式损坏，已停止处理，请联系维护人员。");
      return state;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {version:1,items:{},cards:{},requests:{}};
      throw error;
    }
  }
  async snapshot(): Promise<ConfirmationState> { return this.exclusive(() => this.read()); }
  async change<T>(action: (state: ConfirmationState) => T): Promise<T> {
    return this.exclusive(async () => {
      const state = await this.read(); const result = action(state);
      const cutoff = Date.now() - 90 * 86400_000;
      for (const [id,item] of Object.entries(state.items)) if (item.status === "confirmed" && Date.parse(item.updatedAt) < cutoff) delete state.items[id];
      for (const [id,card] of Object.entries(state.cards)) if (Date.parse(card.createdAt) < cutoff) delete state.cards[id];
      for (const [id,request] of Object.entries(state.requests)) if (request.status === "done" && Date.parse(request.createdAt) < cutoff) delete state.requests[id];
      await mkdir(dirname(this.filePath), {recursive:true});
      const temp = `${this.filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
      try { await writeFile(temp, JSON.stringify(state)+"\n", {mode:0o600}); await rename(temp, this.filePath); }
      catch (error) { await unlink(temp).catch(() => undefined); throw error; }
      return structuredClone(result);
    });
  }
}
