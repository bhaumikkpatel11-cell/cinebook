export function deriveTicketCode(bookingId: string): string {
  const clean = bookingId.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  const part1 = clean.slice(-8, -4).padEnd(4, '0');
  const part2 = clean.slice(-4).padEnd(4, '0');
  return `CB-${part1}-${part2}`;
}

export function formatIcsDate(iso: string): string {
  return new Date(iso)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
}

function escapeIcsText(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll(',', '\\,')
    .replaceAll(';', '\\;')
    .replaceAll('\n', '\\n');
}

export function buildIcsContent(input: {
  bookingId: string;
  movieTitle: string;
  theaterName: string;
  cityName?: string;
  startsAt: string;
  runtimeMin?: number;
  seats: string[];
}): string {
  const startDate = new Date(input.startsAt);
  const endDate = new Date(startDate.getTime() + (input.runtimeMin ?? 130) * 60_000);
  const location = input.cityName ? `${input.theaterName}, ${input.cityName}` : input.theaterName;

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//CineBook//Ticket//EN',
    'BEGIN:VEVENT',
    `UID:${input.bookingId}@cinebook.dev`,
    `DTSTAMP:${formatIcsDate(new Date().toISOString())}`,
    `DTSTART:${formatIcsDate(startDate.toISOString())}`,
    `DTEND:${formatIcsDate(endDate.toISOString())}`,
    `SUMMARY:${escapeIcsText(input.movieTitle)} — CineBook`,
    `LOCATION:${escapeIcsText(location)}`,
    `DESCRIPTION:${escapeIcsText(`Seats: ${input.seats.join(', ')} · Code: ${deriveTicketCode(input.bookingId)}`)}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

export function formatShortCountdown(expiresAt: string): string {
  const diffSec = Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatShowDateIst(iso: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date(iso));
}
