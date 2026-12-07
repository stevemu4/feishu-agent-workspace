const positive = (value, fallback) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback;

export function dailyTiming(config = process.env) {
  // Discovery has its own cap; the older 8-minute CODEX_TIMEOUT_MS belongs
  // to the other model calls and must not silently shorten this 10-minute cap.
  const discoveryTimeoutMs = positive(config.DAILY_DISCOVERY_TIMEOUT_MS, 600000);
  const totalTimeoutMs = Math.max(discoveryTimeoutMs + 360000, positive(config.DAILY_REPORT_TOTAL_TIMEOUT_MS, 1200000));
  const leadMinutes = Math.max(Math.ceil(totalTimeoutMs / 60000) + 1, positive(config.DAILY_PREGENERATE_MINUTES, 10));
  return { discoveryTimeoutMs, totalTimeoutMs, leadMinutes };
}
