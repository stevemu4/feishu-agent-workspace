import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  mentionResponseId,
  type MentionResponseRecord,
  type MentionResponseStore
} from "../core/mentionResponseTracker.ts";
import type { ChatMessage, ChatUser } from "../core/types.ts";

interface StoreFile {
  records: Record<string, MentionResponseRecord>;
}

const RETENTION_MS = 30 * 24 * 60 * 60_000;

export class FileMentionResponseStore implements MentionResponseStore {
  private readonly filePath: string;
  private operationQueue: Promise<void> = Promise.resolve();

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  async observe(
    message: ChatMessage,
    targets: ChatUser[],
    timeoutHours: number
  ): Promise<{ created: number; resolved: number }> {
    return this.runExclusive(async () => {
      const store = await this.read();
      const observedAt = validDate(message.sentAt);
      let resolved = 0;
      for (const record of Object.values(store.records)) {
        if (
          record.chatId === message.chatId &&
          record.targetId === message.senderId &&
          !record.respondedAt &&
          !record.remindedAt &&
          Date.parse(record.mentionedAt) < observedAt.getTime()
        ) {
          record.respondedAt = observedAt.toISOString();
          resolved += 1;
        }
      }

      let created = 0;
      for (const target of targets) {
        const id = mentionResponseId(message.id, target.id);
        if (store.records[id]) continue;
        store.records[id] = {
          id,
          chatId: message.chatId,
          sourceMessageId: message.id,
          requesterId: message.senderId,
          requesterName: message.senderName,
          targetId: target.id,
          targetName: target.name,
          sourceText: message.text,
          mentionedAt: observedAt.toISOString(),
          dueAt: new Date(observedAt.getTime() + timeoutHours * 60 * 60_000).toISOString()
        };
        created += 1;
      }

      prune(store, observedAt.getTime());
      if (created || resolved) await this.write(store);
      return { created, resolved };
    });
  }

  async listDue(now: Date): Promise<MentionResponseRecord[]> {
    return this.runExclusive(async () => {
      const store = await this.read();
      return Object.values(store.records)
        .filter((record) => !record.respondedAt && !record.remindedAt && Date.parse(record.dueAt) <= now.getTime())
        .sort((left, right) => left.dueAt.localeCompare(right.dueAt))
        .map((record) => structuredClone(record));
    });
  }

  async resolveReaction(
    sourceMessageId: string,
    targetId: string,
    reactedAt: string
  ): Promise<{ chatId: string; resolved: boolean } | undefined> {
    return this.runExclusive(async () => {
      const store = await this.read();
      const record = store.records[mentionResponseId(sourceMessageId, targetId)];
      if (!record) return undefined;
      const date = new Date(reactedAt);
      if (Number.isNaN(date.getTime()) || date.getTime() < Date.parse(record.mentionedAt)) {
        return { chatId: record.chatId, resolved: false };
      }
      if (record.respondedAt || record.remindedAt) return { chatId: record.chatId, resolved: false };
      record.respondedAt = date.toISOString();
      await this.write(store);
      return { chatId: record.chatId, resolved: true };
    });
  }

  async getDue(id: string, now: Date): Promise<MentionResponseRecord | undefined> {
    return this.runExclusive(async () => {
      const record = (await this.read()).records[id];
      return record && !record.respondedAt && !record.remindedAt && Date.parse(record.dueAt) <= now.getTime()
        ? structuredClone(record)
        : undefined;
    });
  }

  async markReminded(id: string, remindedAt: string): Promise<void> {
    await this.runExclusive(async () => {
      const store = await this.read();
      const record = store.records[id];
      if (!record || record.respondedAt || record.remindedAt) return;
      record.remindedAt = validDate(remindedAt).toISOString();
      prune(store, Date.parse(record.remindedAt));
      await this.write(store);
    });
  }

  private async read(): Promise<StoreFile> {
    try {
      return JSON.parse(await readFile(this.filePath, "utf8")) as StoreFile;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { records: {} };
      throw error;
    }
  }

  private async write(store: StoreFile): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      await writeFile(temporaryPath, `${JSON.stringify(store, null, 2)}\n`, "utf8");
      await rename(temporaryPath, this.filePath);
    } catch (error) {
      await unlink(temporaryPath).catch(() => undefined);
      throw error;
    }
  }

  private runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationQueue.then(operation, operation);
    this.operationQueue = result.then(() => undefined, () => undefined);
    return result;
  }
}

function validDate(value: string): Date {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function prune(store: StoreFile, nowMs: number): void {
  for (const [id, record] of Object.entries(store.records)) {
    const terminalAt = record.respondedAt || record.remindedAt;
    if (terminalAt && nowMs - Date.parse(terminalAt) > RETENTION_MS) delete store.records[id];
  }
}
