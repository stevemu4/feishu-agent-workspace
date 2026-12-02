import { defaultHttpInstance } from "@larksuiteoapi/node-sdk";

// Applies to API, token acquisition and WebSocket bootstrap requests.
// Transport cancellation covers connection stalls too; no orphaned request is retried.
export function installFeishuHttpDeadline(timeoutMs = 30_000): number {
  return defaultHttpInstance.interceptors.request.use((request) => {
    request.timeout = Math.min(request.timeout || timeoutMs, timeoutMs);
    const deadline = AbortSignal.timeout(timeoutMs);
    request.signal = request.signal ? AbortSignal.any([request.signal as AbortSignal, deadline]) : deadline;
    return request;
  });
}
