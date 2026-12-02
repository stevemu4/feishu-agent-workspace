export const meteredFetch: typeof globalThis.fetch;
export function startRuntimeMonitor(wsClient: {getConnectionStatus?: () => {state: string}}): ReturnType<typeof setInterval> | null;
