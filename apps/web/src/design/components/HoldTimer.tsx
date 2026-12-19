import { useEffect, useMemo, useRef, useState } from 'react';

export interface HoldTimerProps {
  expiresAt: string;
  serverNow?: string;
  totalDurationSec?: number;
  onExpire?: () => void;
}

const DOT_COUNT = 30;

function formatMmSs(totalSeconds: number): string {
  const clamped = Math.max(0, Math.ceil(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function HoldTimer({
  expiresAt,
  serverNow,
  totalDurationSec = 300,
  onExpire,
}: HoldTimerProps) {
  // Capture server-vs-client clock skew once per hold timestamp.
  const skewMs = useMemo(() => {
    if (!serverNow) return 0;
    return new Date(serverNow).getTime() - Date.now();
  }, [serverNow]);

  const expiresMs = useMemo(() => new Date(expiresAt).getTime(), [expiresAt]);

  const computeRemainingSec = () => {
    const correctedNow = Date.now() + skewMs;
    return Math.max(0, Math.ceil((expiresMs - correctedNow) / 1000));
  };

  const [remainingSec, setRemainingSec] = useState<number>(computeRemainingSec);
  const expiredCalledRef = useRef(false);
  const lastAnnouncedRef = useRef<number | null>(null);
  const [announcement, setAnnouncement] = useState('');

  useEffect(() => {
    expiredCalledRef.current = false;
    lastAnnouncedRef.current = null;
    const initial = computeRemainingSec();
    setRemainingSec(initial);
    if (initial <= 0 && !expiredCalledRef.current) {
      expiredCalledRef.current = true;
      onExpire?.();
    }
  }, [expiresMs, skewMs]);

  useEffect(() => {
    const id = window.setInterval(() => {
      const next = computeRemainingSec();
      setRemainingSec(next);

      if (next === 60 || (next > 60 && next % 60 === 0)) {
        if (lastAnnouncedRef.current !== next) {
          lastAnnouncedRef.current = next;
          setAnnouncement(
            `${Math.round(next / 60)} minute${next === 60 ? '' : 's'} remaining on your seat hold.`,
          );
        }
      }

      if (next <= 0) {
        window.clearInterval(id);
        if (!expiredCalledRef.current) {
          expiredCalledRef.current = true;
          setAnnouncement('Your seat hold has expired.');
          onExpire?.();
        }
      }
    }, 1000);

    return () => window.clearInterval(id);
  }, [expiresMs, skewMs, onExpire]);

  const isUrgent = remainingSec < 60;
  const filledDots = Math.max(
    0,
    Math.min(DOT_COUNT, Math.round((remainingSec / totalDurationSec) * DOT_COUNT)),
  );

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-xs font-medium uppercase tracking-wider text-muted">Hold timer</span>
        <span
          data-testid="hold-timer-digits"
          className={[
            'font-dot text-3xl font-black tabular-nums leading-none',
            isUrgent ? 'text-red' : 'text-text',
          ].join(' ')}
        >
          {formatMmSs(remainingSec)}
        </span>
      </div>
      <div className="flex items-center gap-[3px]" aria-hidden="true">
        {Array.from({ length: DOT_COUNT }, (_, idx) => {
          const active = idx < filledDots;
          return (
            <span
              key={idx}
              className={[
                'h-2 flex-1 rounded-full transition-colors',
                active ? (isUrgent ? 'bg-red' : 'bg-green') : 'bg-surface-2',
              ].join(' ')}
            />
          );
        })}
      </div>
      <span aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </div>
  );
}
