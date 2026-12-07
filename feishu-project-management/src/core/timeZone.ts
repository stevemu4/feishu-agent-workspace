// Date parsing and reminder calculations use the process's local timezone.
// Keep that clock aligned with the daily scheduler unless TZ is explicit.
export function configureProcessTimeZone(dailySummaryTimeZone: string): string {
  const zone = process.env.TZ || dailySummaryTimeZone;
  new Intl.DateTimeFormat("en", { timeZone: zone }); // reject invalid config at startup
  process.env.TZ = zone;
  return zone;
}
