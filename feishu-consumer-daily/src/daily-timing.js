const positive = (value, fallback) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback;

export function dailyTiming(config = process.env) {
  // Discovery has its own cap; the older 8-minute CODEX_TIMEOUT_MS belongs
  // to the other model calls and must not silently shorten this 10-minute cap.
  const discoveryTimeoutMs = positive(config.DAILY_DISCOVERY_TIMEOUT_MS, 600000);
  const totalTimeoutMs = Math.max(discoveryTimeoutMs + 360000, positive(config.DAILY_REPORT_TOTAL_TIMEOUT_MS, 1200000));
  const leadMinutes = Math.max(Math.ceil(totalTimeoutMs / 60000) + 1, positive(config.DAILY_PREGENERATE_MINUTES, 10));
  return { discoveryTimeoutMs, totalTimeoutMs, leadMinutes };
}

// A scheduled issue always covers yesterday. Manual delivery is a separate action.
export function dailySchedule({ dailyChatId, dailyReportHour: hour, dailyReportMinute: minute }, now = Date.now()) {
  const valid = Number.isInteger(hour) && hour >= 0 && hour < 12 &&
    Number.isInteger(minute) && minute >= 0 && minute < 60;
  const time = valid && dailyChatId ? [hour, minute].map(n => String(n).padStart(2, '0')).join(':') : '';
  let next = '';
  if (time) {
    const day = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
    const start = Date.parse(day + 'T' + time + ':00+08:00');
    const nextDay = new Date(start + 8 * 3600000 + (now > start ? 86400000 : 0));
    next = nextDay.toISOString().slice(0, 10) + ' ' + time;
  }
  const issue = !valid ? '日报排程无效，已暂停定时发送。请修改为北京时间 00:00–11:59 并重启。'
    : time === '11:59' ? '距离中午截止不足或等于一分钟，几乎没有重试窗口。' : '';
  return { valid, time, next, issue };
}
