// Serialize read/modify/write operations for each project inside this process.
import type { ProjectRecord } from "./types.ts";
const queues = new Map<ProjectRecord["id"], Promise<unknown>>();
export async function withProjectMutation<T>(id: ProjectRecord["id"], action: () => Promise<T>): Promise<T> {
  const task=(queues.get(id)||Promise.resolve()).then(action,action);
  queues.set(id,task);
  try { return await task; } finally { if(queues.get(id)===task) queues.delete(id); }
}
