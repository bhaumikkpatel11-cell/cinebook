const IST_TZ = 'Asia/Kolkata';

export function formatRupees(paise: number): string {
  const rupees = Math.round(paise / 100);
  return `₹${rupees.toLocaleString('en-IN')}`;
}

export function formatRuntime(runtimeMin: number): string {
  const h = Math.floor(runtimeMin / 60);
  const m = runtimeMin % 60;
  if (h === 0) return `${m}m`;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

export function getTodayIstDate(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function addDaysToDateString(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function getNextIstDays(count = 7, now: Date = new Date()) {
  const today = getTodayIstDate(now);
  return Array.from({ length: count }, (_, idx) => {
    const date = addDaysToDateString(today, idx);
    const utcMidday = new Date(`${date}T12:00:00+05:30`);
    const weekday = new Intl.DateTimeFormat('en-US', {
      timeZone: IST_TZ,
      weekday: 'short',
    })
      .format(utcMidday)
      .toUpperCase();
    const dayNum = new Intl.DateTimeFormat('en-US', {
      timeZone: IST_TZ,
      day: '2-digit',
    }).format(utcMidday);
    return { date, weekday, dayNum, isToday: idx === 0 };
  });
}

export function formatShowTimeIst(isoString: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: IST_TZ,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(isoString));
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
}
