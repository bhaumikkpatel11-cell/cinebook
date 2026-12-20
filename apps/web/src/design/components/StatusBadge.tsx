export type BookingBadgeStatus = 'CONFIRMED' | 'CANCELLED' | 'EXPIRED' | 'PENDING' | 'FAILED';

const STATUS_CLASSES: Record<BookingBadgeStatus, string> = {
  CONFIRMED: 'border-green/50 text-green bg-green/10',
  CANCELLED: 'border-red/50 text-red bg-red/10',
  FAILED: 'border-red/50 text-red bg-red/10',
  EXPIRED: 'border-amber/50 text-amber-ink bg-amber/10',
  PENDING: 'border-cyan/50 text-cyan bg-cyan/10',
};

export function StatusBadge({ status }: { status: BookingBadgeStatus }) {
  return (
    <span
      className={[
        'inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-semibold tracking-wider uppercase',
        STATUS_CLASSES[status],
      ].join(' ')}
    >
      {status}
    </span>
  );
}
