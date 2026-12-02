// Feishu SDK errors are axios errors: they carry `config.headers.Authorization`
// (a live tenant bearer token) and the raw request. `console.error(msg, error)`
// dumps all of that into launchd logs. Always log through safeError().

export function redactSensitiveText(value: unknown): string {
  let text = String(value ?? "");
  for (const [key, secret] of Object.entries(process.env)) {
    if (/(?:SECRET|TOKEN|PASSWORD|API_KEY|APP_KEY)/i.test(key) && secret && secret.length >= 6) text = text.split(secret).join("[REDACTED]");
  }
  return text
    .replace(/(Authorization\s*[:=]\s*['"]?Bearer\s+)[^\s'",}\]]+/gi, "$1[REDACTED]")
    .replace(/(Bearer\s+)[^\s'",}\]]+/gi, "$1[REDACTED]")
    .replace(
      /((?:app_secret|client_secret|api[_-]?key|access[_-]?token|refresh[_-]?token|tenant_access_token|token)\s*["']?\s*[:=]\s*['"]?)[^'",}\s&]+/gi,
      "$1[REDACTED]"
    );
}

export function safeError(error: unknown): string {
  if (!error || typeof error !== "object") return redactSensitiveText(error || "unknown error").slice(0, 1200);
  const source = error as {
    name?: unknown;
    message?: unknown;
    code?: unknown;
    status?: unknown;
    stack?: unknown;
    response?: { status?: unknown; data?: { code?: unknown; msg?: unknown } };
    config?: { url?: unknown };
  };
  const parts = [`${redactSensitiveText(source.name || "Error")}: ${redactSensitiveText(source.message || "unknown error")}`];
  if (source.code) parts.push(`code=${redactSensitiveText(source.code)}`);
  const status = source.status ?? source.response?.status;
  if (typeof status === "number") parts.push(`status=${status}`);
  const data = source.response?.data;
  if (typeof data?.code === "number") parts.push(`feishuCode=${data.code}`);
  if (data?.msg) parts.push(`feishuMsg=${redactSensitiveText(data.msg)}`);
  // First stack frames locate the failure without dumping the request object.
  const frames = typeof source.stack === "string" ? source.stack.split("\n").slice(1, 4).map((line) => line.trim()).join(" | ") : "";
  if (frames) parts.push(`at=${redactSensitiveText(frames)}`);
  return parts.join(" ").slice(0, 1600);
}

type Level = "error" | "warn" | "info" | "debug" | "trace";
export function createSafeSdkLogger(sink: (level: Level, text: string) => void) {
  // LoggerProxy wraps variadic arguments in arrays. Never stringify arbitrary
  // objects: Axios config/data and WS headers contain live credentials.
  function format(value: unknown, depth = 0): string {
    if (Array.isArray(value)) return depth < 3 ? value.slice(0, 12).map((item) => format(item, depth + 1)).join(" ") : "[nested SDK arguments]";
    return typeof value === "object" && value !== null ? safeError(value) : redactSensitiveText(value).slice(0, 1600);
  }
  const emit = (level: Level) => (...args: unknown[]) => sink(level, format(args).slice(0, 4000));
  return { error: emit("error"), warn: emit("warn"), info: emit("info"), debug: emit("debug"), trace: emit("trace") };
}

export const sdkLogger = createSafeSdkLogger((level, text) => {
  const write = level === "trace" || level === "debug" ? console.debug : console[level];
  write(`[feishu-sdk] ${text}`);
});
