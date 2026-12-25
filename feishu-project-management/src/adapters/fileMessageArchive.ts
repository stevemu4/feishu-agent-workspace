import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { ChatMessage, DailySummaryRun, MessageArchive } from "../core/types.ts";
import { localDateKey } from "../core/dailySummary.ts";

interface ArchiveFile {
  messages: Record<string, ChatMessage>;
  dailySummaryRuns: Record<string, DailySummaryRun>;
}

const EMPTY_ARCHIVE: ArchiveFile = {
  messages: {},
  dailySummaryRuns: {}
};

export class FileMessageArchive implements MessageArchive {
  private readonly filePath: string;
  private operationQueue: Promise<void> = Promise.resolve();

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  async append(message: ChatMessage): Promise<void> {
    await this.runExclusive(async () => {
      const archive = await this.read();
      if (!archive.messages[message.id]) {
        archive.messages[message.id] = structuredClone(message);
        await this.write(archive);
      }
    });
  }

  async listUnanalyzed(chatId:string,after:string,until:string):Promise<ChatMessage[]> {
    return this.runExclusive(async()=>{
      const archive=await this.read(), seen=new Set<string>();
      let lower=Date.parse(after);
      for(const run of Object.values(archive.dailySummaryRuns)){
        if(run.chatId!==chatId)continue;
        // Never replay legacy reports for which individual IDs are unknown.
        if(!run.analyzedIds && run.messageCount>0)lower=Math.max(lower,Date.parse(run.coveredThrough||run.completedAt));
        for(const id of run.analyzedIds||[])seen.add(id);
      }
      return Object.values(archive.messages).filter(m=>m.chatId===chatId&&!seen.has(m.id)&&
        Date.parse(m.sentAt)>lower&&Date.parse(m.sentAt)<=Date.parse(until));
    });
  }

  async listByIds(chatId: string, ids: string[]): Promise<ChatMessage[]> {
    return this.runExclusive(async () => {
      const archive = await this.read();
      return ids.map(id => {
        const message = archive.messages[id];
        if (!message || message.chatId !== chatId) throw new Error("未完成的日报消息无法核对，请检查归档。");
        return structuredClone(message);
      });
    });
  }

  async listByLocalDate(chatId: string, dateKey: string, timeZone: string): Promise<ChatMessage[]> {
    return this.runExclusive(async () => {
      const archive = await this.read();
      return Object.values(archive.messages)
        .filter((message) => message.chatId === chatId && localDateKey(message.sentAt, timeZone) === dateKey)
        .sort((left, right) => left.sentAt.localeCompare(right.sentAt))
        .map((message) => structuredClone(message));
    });
  }

  async listAfter(chatId: string, afterExclusive: string, untilInclusive: string): Promise<ChatMessage[]> {
    return this.runExclusive(async () => {
      const archive = await this.read();
      return Object.values(archive.messages)
        .filter((message) =>
          message.chatId === chatId &&
          Date.parse(message.sentAt) > Date.parse(afterExclusive) &&
          Date.parse(message.sentAt) <= Date.parse(untilInclusive)
        )
        .sort((left, right) => left.sentAt.localeCompare(right.sentAt))
        .map((message) => structuredClone(message));
    });
  }

  async getDailySummaryRun(chatId: string, dateKey: string): Promise<DailySummaryRun | undefined> {
    return this.runExclusive(async () => {
      const archive = await this.read();
      const run = archive.dailySummaryRuns[runKey(chatId, dateKey)];
      return run ? structuredClone(run) : undefined;
    });
  }

  async getLatestDailySummaryRun(chatId: string): Promise<DailySummaryRun | undefined> {
    return this.runExclusive(async () => {
      const archive = await this.read();
      const latest = Object.values(archive.dailySummaryRuns)
        .filter((run) => run.chatId === chatId)
        .sort((left, right) => right.completedAt.localeCompare(left.completedAt))[0];
      return latest ? structuredClone(latest) : undefined;
    });
  }

  async markDailySummaryRun(run: DailySummaryRun): Promise<void> {
    await this.runExclusive(async () => {
      const archive = await this.read();
      archive.dailySummaryRuns[runKey(run.chatId, run.dateKey)] = structuredClone(run);
      await this.write(archive);
    });
  }

  async pruneMessagesBefore(cutoff: string): Promise<void> {
    await this.runExclusive(async () => {
      const archive = await this.read();
      const latest = new Map<string, DailySummaryRun>();
      for (const run of Object.values(archive.dailySummaryRuns)) {
        if ((latest.get(run.chatId)?.completedAt ?? "") < run.completedAt) latest.set(run.chatId, run);
      }
      const pending = new Set([...latest.values()].flatMap(run => run.pendingIds ?? []));
      let changed = false;
      for (const [messageId, message] of Object.entries(archive.messages)) {
        if (!pending.has(messageId) && Date.parse(message.sentAt) < Date.parse(cutoff)) {
          delete archive.messages[messageId];
          changed = true;
        }
      }
      if (changed) await this.write(archive);
    });
  }

  private async read(): Promise<ArchiveFile> {
    try {
      return JSON.parse(await readFile(this.filePath, "utf8")) as ArchiveFile;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return structuredClone(EMPTY_ARCHIVE);
      throw error;
    }
  }

  private async write(archive: ArchiveFile): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      await writeFile(temporaryPath, `${JSON.stringify(archive, null, 2)}\n`, "utf8");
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

function runKey(chatId: string, dateKey: string): string {
  return `${chatId}:${dateKey}`;
}
