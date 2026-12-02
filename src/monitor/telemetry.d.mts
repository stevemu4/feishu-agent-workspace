export class UsageMeter {
  constructor(dir: string);
  dir: string;
  record(row: Record<string, unknown>): void;
  summary(from?: string, to?: string): Record<string, any>;
}
export function createMeteredFetch(meter: UsageMeter): (url: string, options: RequestInit, fetchImpl?: typeof fetch) => Promise<Response>;
export function startRuntimeMonitor(client: { getConnectionStatus(): { state: string } }, options?: { meter?: UsageMeter; directory?: string; intervalMs?: number }): ReturnType<typeof setInterval> | null;
