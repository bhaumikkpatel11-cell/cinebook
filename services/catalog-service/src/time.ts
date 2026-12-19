const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/**
 * Returns today's date string (YYYY-MM-DD) in Asia/Kolkata.
 */
export function getTodayIstDate(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return ist.toISOString().slice(0, 10);
}

/**
 * Adds `days` to a YYYY-MM-DD string using UTC calendar math.
 */
export function addDaysToDate(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Returns UTC [start, end) timestamps corresponding to a full day in Asia/Kolkata.
 */
export function getIstDayBounds(dateStr: string): { start: Date; end: Date } {
  const start = new Date(`${dateStr}T00:00:00+05:30`);
  const nextDate = addDaysToDate(dateStr, 1);
  const end = new Date(`${nextDate}T00:00:00+05:30`);
  return { start, end };
}

/**
 * Returns a Date for a specific HH:MM wall-clock time on a YYYY-MM-DD in Asia/Kolkata.
 */
export function istTimeToDate(dateStr: string, hour: number, minute: number): Date {
  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  return new Date(`${dateStr}T${hh}:${mm}:00+05:30`);
}
