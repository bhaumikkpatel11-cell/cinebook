import { motion } from 'motion/react';
import { JELLY_KEYFRAMES, JELLY_TRANSITION } from '../motion';
import { formatRupees } from '@/lib/format';

export type SeatState = 'available' | 'selected' | 'held' | 'sold' | 'blocked';

export interface SeatProps {
  code: string;
  pricePaise: number;
  state: SeatState;
  onToggle?: (code: string) => void;
}

export function Seat({ code, pricePaise, state, onToggle }: SeatProps) {
  if (state === 'blocked') {
    return (
      <span
        aria-hidden="true"
        className="inline-block h-[28px] w-[30px] rounded-[11px_11px_8px_8px] opacity-0"
      />
    );
  }

  const number = code.replace(/^[A-Z]+/, '');
  const disabled = state === 'sold' || state === 'held';
  const stateText =
    state === 'selected'
      ? 'selected'
      : state === 'held'
        ? 'held by another user'
        : state === 'sold'
          ? 'sold'
          : 'available';

  const label = `Seat ${code}, ${formatRupees(pricePaise)}, ${stateText}`;

  const classByState: Record<Exclude<SeatState, 'blocked'>, string> = {
    available: 'cb-seat-available text-transparent hover:border-line-strong hover:brightness-125',
    selected: 'cb-seat-selected font-bold',
    held: 'cb-seat-held text-transparent cursor-not-allowed',
    sold: 'cb-seat-sold cursor-not-allowed',
  };

  return (
    <motion.button
      type="button"
      disabled={disabled}
      aria-label={label}
      aria-pressed={state === 'selected'}
      onClick={() => {
        if (!disabled) onToggle?.(code);
      }}
      animate={state === 'selected' ? JELLY_KEYFRAMES : { scaleX: 1, scaleY: 1 }}
      transition={state === 'selected' ? JELLY_TRANSITION : { duration: 0.15 }}
      className={[
        'inline-flex h-[28px] w-[30px] items-center justify-center rounded-[11px_11px_8px_8px]',
        'font-mono text-[10px] leading-none transition-colors cursor-pointer select-none',
        classByState[state],
      ].join(' ')}
    >
      {state === 'selected' ? number : state === 'sold' ? '×' : ''}
    </motion.button>
  );
}

export function SeatLegend() {
  return (
    <div className="flex flex-wrap items-center justify-center gap-5 text-xs text-muted">
      <span className="inline-flex items-center gap-2">
        <span className="cb-seat-available inline-block h-5 w-5 rounded-[7px_7px_5px_5px]" />
        Available
      </span>
      <span className="inline-flex items-center gap-2">
        <span className="cb-seat-selected inline-flex h-5 w-5 items-center justify-center rounded-[7px_7px_5px_5px] font-mono text-[9px] font-bold">
          7
        </span>
        Your pick
      </span>
      <span className="inline-flex items-center gap-2">
        <span className="cb-seat-held inline-block h-5 w-5 rounded-[7px_7px_5px_5px]" />
        Held by others
      </span>
      <span className="inline-flex items-center gap-2">
        <span className="cb-seat-sold inline-flex h-5 w-5 items-center justify-center rounded-[7px_7px_5px_5px] font-mono text-[10px]">
          ×
        </span>
        Sold
      </span>
    </div>
  );
}
