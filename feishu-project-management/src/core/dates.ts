const WEEKDAY_MAP = new Map<string, number>([
  ["一", 1],
  ["二", 2],
  ["三", 3],
  ["四", 4],
  ["五", 5],
  ["六", 6],
  ["日", 0],
  ["天", 0]
]);

export function toDateOnly(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function toIso(date: Date): string {
  return date.toISOString();
}

export function parseDateOnly(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function differenceInCalendarDays(left: Date, right: Date): number {
  const ms = startOfDay(left).getTime() - startOfDay(right).getTime();
  return Math.round(ms / 86_400_000);
}

export function hoursBetween(later: Date, earlier: Date): number {
  return (later.getTime() - earlier.getTime()) / 3_600_000;
}

export function normalizeMentionedDate(text: string, base: Date): string | undefined {
  const iso = text.match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?/);
  if (iso) {
    return validDateOnly(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  }

  const monthDay = text.match(/(\d{1,2})月(\d{1,2})[日号]?/);
  if (monthDay) {
    const month = Number(monthDay[1]);
    const day = Number(monthDay[2]);
    let year = base.getFullYear();
    const currentYearDate = validDate(year, month, day);
    if (!currentYearDate) return undefined;
    const daysBehind = differenceInCalendarDays(currentYearDate, base);
    if (daysBehind < -180) year += 1;
    return validDateOnly(year, month, day);
  }

  if (/后天/.test(text)) return toDateOnly(addDays(base, 2));
  if (/明天/.test(text)) return toDateOnly(addDays(base, 1));
  if (/今天/.test(text)) return toDateOnly(base);
  if (/昨天/.test(text)) return toDateOnly(addDays(base, -1));

  const week = text.match(/(这周|本周|下周|下星期|本星期|星期|周)([一二三四五六日天])/);
  if (!week) return undefined;

  const targetWeekday = WEEKDAY_MAP.get(week[2]);
  if (targetWeekday === undefined) return undefined;

  const currentWeekday = base.getDay();
  let delta = targetWeekday - currentWeekday;
  if (/下周|下星期/.test(week[1])) delta += 7;
  if (/^(周|星期)$/.test(week[1]) && delta < 0) delta += 7;
  return toDateOnly(addDays(base, delta));
}

function validDateOnly(year: number, month: number, day: number): string | undefined {
  const date = validDate(year, month, day);
  return date ? toDateOnly(date) : undefined;
}

function validDate(year: number, month: number, day: number): Date | undefined {
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return undefined;
  }
  return date;
}
