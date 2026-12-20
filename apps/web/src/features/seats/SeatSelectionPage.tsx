import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MyBookingsPage, SeatMap as SeatMapSchema } from '@cinebook/contracts/booking';
import { ShowDetail } from '@cinebook/contracts/catalog';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Clock } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router';
import { ThemeToggle } from '@/app/layout/ThemeToggle';
import {
  Button,
  Card,
  DotHeading,
  ErrorState,
  HoldTimer,
  Skeleton,
  useToastStore,
} from '@/design/components';
import { apiFetch } from '@/lib/api/client';
import { useAuthStore } from '@/lib/auth/store';
import { formatRupees, formatShowTimeIst } from '@/lib/format';
import { MAX_SELECTED_SEATS, useSeatSelectionStore } from '@/lib/hold/selection';
import { useHoldStore } from '@/lib/hold/store';
import { useHold } from '@/lib/hold/useHold';
import { useSeatSocket } from '@/lib/realtime/useSeatSocket';
import { SeatMap } from './SeatMap';

const EMPTY_SEATS: string[] = [];

function formatLocalFeedTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--:--:--';
  return date.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function formatShowDateIst(iso: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date(iso));
}

export const seatKeys = {
  show: (showId: string) => ['show', showId] as const,
  seats: (showId: string) => ['show-seats', showId] as const,
};

export default function SeatSelectionPage() {
  const { showId = '' } = useParams();
  const navigate = useNavigate();
  const authStatus = useAuthStore((s) => s.status);
  const pushToast = useToastStore((s) => s.push);

  const selectedSeats = useSeatSelectionStore((s) => s.byShow[showId] ?? EMPTY_SEATS);
  const toggleSeatInStore = useSeatSelectionStore((s) => s.toggleSeat);
  const removeSeats = useSeatSelectionStore((s) => s.removeSeats);
  const activeHold = useHoldStore((s) => s.byShow[showId]);
  const isExpired = useHoldStore((s) => Boolean(s.expiredByShow[showId]));
  const setHold = useHoldStore((s) => s.setHold);
  const markExpired = useHoldStore((s) => s.markExpired);
  const clearHold = useHoldStore((s) => s.clearHold);

  const [optimisticHeld, setOptimisticHeld] = useState<string[]>([]);
  const [shakingSeats, setShakingSeats] = useState<string[]>([]);
  const shakeTimerRef = useRef<number | undefined>(undefined);
  const checkedExistingRef = useRef<string | null>(null);

  const selectedSeatsRef = useRef<string[]>(selectedSeats);
  selectedSeatsRef.current = selectedSeats;
  const activeHoldRef = useRef(activeHold);
  activeHoldRef.current = activeHold;

  const triggerSeatsTakenFeedback = useCallback((seats: string[]) => {
    setOptimisticHeld((prev) => Array.from(new Set([...prev, ...seats])));
    setShakingSeats(seats);
    if (shakeTimerRef.current) {
      window.clearTimeout(shakeTimerRef.current);
    }
    shakeTimerRef.current = window.setTimeout(() => {
      setShakingSeats([]);
    }, 350);
  }, []);

  const handleRealtimeLocked = useCallback(
    (lockedSeats: string[]) => {
      if (activeHoldRef.current) return;
      const currentSelected = selectedSeatsRef.current;
      if (currentSelected.length === 0) return;
      const lockedSet = new Set(lockedSeats);
      const stolen = currentSelected.filter((code) => lockedSet.has(code));
      if (stolen.length === 0) return;

      removeSeats(showId, stolen);
      triggerSeatsTakenFeedback(stolen);
      pushToast(
        `${stolen.join(', ')} just taken — pick another ${stolen.length === 1 ? 'seat' : 'seats'}`,
        'error',
      );
    },
    [removeSeats, showId, triggerSeatsTakenFeedback, pushToast],
  );

  const { connected, viewers, feed, fadingSeats } = useSeatSocket({
    showId,
    onSeatLocked: handleRealtimeLocked,
  });

  const showQuery = useQuery({
    queryKey: seatKeys.show(showId),
    enabled: Boolean(showId),
    queryFn: ({ signal }) => apiFetch(`/shows/${showId}`, { schema: ShowDetail, signal }),
  });

  const seatsQuery = useQuery({
    queryKey: seatKeys.seats(showId),
    enabled: Boolean(showId),
    refetchInterval: connected ? 30_000 : 5_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    queryFn: ({ signal }) => apiFetch(`/shows/${showId}/seats`, { schema: SeatMapSchema, signal }),
  });

  useEffect(() => {
    return () => {
      if (shakeTimerRef.current) window.clearTimeout(shakeTimerRef.current);
    };
  }, []);

  const { holdSeats, releaseHold, holding, releasing } = useHold({
    showId,
    onRefetchSeats: () => seatsQuery.refetch(),
    onSeatsTaken: triggerSeatsTakenFeedback,
  });

  // Clear optimistic held overlay once a fresh server refetch arrives.
  useEffect(() => {
    if (seatsQuery.data && optimisticHeld.length > 0 && !seatsQuery.isFetching) {
      setOptimisticHeld([]);
    }
  }, [seatsQuery.data, seatsQuery.isFetching, optimisticHeld.length]);

  // Recover an active PENDING hold for this show when arriving/reloading signed in.
  useEffect(() => {
    if (authStatus !== 'authenticated' || !showId || activeHold || isExpired) return;
    if (checkedExistingRef.current === showId) return;
    checkedExistingRef.current = showId;

    let cancelled = false;
    apiFetch('/me/bookings?status=upcoming', { schema: MyBookingsPage })
      .then((page) => {
        if (cancelled) return;
        const found = page.items.find(
          (b) =>
            b.showId === showId &&
            b.status === 'PENDING' &&
            new Date(b.expiresAt).getTime() > Date.now(),
        );
        if (found) {
          setHold({
            bookingId: found.id,
            showId: found.showId,
            seats: found.seats,
            totalPaise: found.totalPaise,
            expiresAt: found.expiresAt,
            serverNow: new Date().toISOString(),
            note: 'You already have seats held for this show.',
          });
        }
      })
      .catch(() => {
        // Non-fatal; user can still pick seats normally.
      });

    return () => {
      cancelled = true;
    };
  }, [authStatus, showId, activeHold, isExpired, setHold]);

  const bookedSet = useMemo(
    () => new Set(seatsQuery.data?.booked ?? []),
    [seatsQuery.data?.booked],
  );

  const heldSet = useMemo(() => {
    const s = new Set(seatsQuery.data?.held ?? []);
    for (const code of optimisticHeld) s.add(code);
    return s;
  }, [seatsQuery.data?.held, optimisticHeld]);

  // Deselect any picked seat that became booked or held by another user after refetch.
  useEffect(() => {
    if (!seatsQuery.data || activeHold || selectedSeats.length === 0) return;
    const lost = selectedSeats.filter((code) => bookedSet.has(code) || heldSet.has(code));
    if (lost.length > 0) {
      removeSeats(showId, lost);
      pushToast(
        `${lost.join(', ')} ${lost.length === 1 ? 'is' : 'are'} no longer available.`,
        'error',
      );
    }
  }, [
    seatsQuery.data,
    activeHold,
    selectedSeats,
    bookedSet,
    heldSet,
    removeSeats,
    showId,
    pushToast,
  ]);

  const selectedSet = useMemo(() => {
    const s = new Set<string>();
    if (activeHold) {
      for (const seat of activeHold.seats) s.add(seat.code);
      return s;
    }
    for (const code of seatsQuery.data?.mine ?? []) s.add(code);
    for (const code of selectedSeats) s.add(code);
    return s;
  }, [activeHold, seatsQuery.data?.mine, selectedSeats]);

  const shakingSet = useMemo(() => new Set(shakingSeats), [shakingSeats]);

  const handleToggleSeat = useCallback(
    (code: string) => {
      if (activeHold) return;
      const result = toggleSeatInStore(showId, code, MAX_SELECTED_SEATS);
      if (result.status === 'limit') {
        pushToast(`You can pick up to ${MAX_SELECTED_SEATS} seats`, 'error');
      }
    },
    [activeHold, toggleSeatInStore, showId, pushToast],
  );

  const tierByRow = useMemo(() => {
    const map = new Map<string, { name: string; pricePaise: number }>();
    for (const tier of showQuery.data?.tiers ?? []) {
      for (const r of tier.rows) {
        map.set(r, { name: tier.name, pricePaise: tier.pricePaise });
      }
    }
    return map;
  }, [showQuery.data?.tiers]);

  const selectionSummary = useMemo(() => {
    const groups = new Map<string, { tier: string; pricePaise: number; seats: string[] }>();
    let totalPaise = 0;

    for (const code of selectedSeats) {
      const row = code.replace(/[0-9]+$/, '');
      const tier = tierByRow.get(row) ?? { name: 'STANDARD', pricePaise: 20000 };
      totalPaise += tier.pricePaise;
      const existing = groups.get(tier.name);
      if (existing) {
        existing.seats.push(code);
      } else {
        groups.set(tier.name, { tier: tier.name, pricePaise: tier.pricePaise, seats: [code] });
      }
    }

    return { groups: Array.from(groups.values()), totalPaise };
  }, [selectedSeats, tierByRow]);

  const handleHoldClick = async () => {
    if (selectedSeats.length === 0) return;
    if (authStatus !== 'authenticated') {
      navigate(`/login?next=${encodeURIComponent(`/shows/${showId}/seats`)}`);
      return;
    }
    await holdSeats(selectedSeats);
  };

  const handleExpire = useCallback(() => {
    markExpired(showId);
    void seatsQuery.refetch();
  }, [markExpired, showId, seatsQuery]);

  const handlePickAgain = () => {
    clearHold(showId);
    void seatsQuery.refetch();
  };

  if (showQuery.isLoading) {
    return (
      <div className="min-h-screen px-5 py-6 sm:px-8">
        <div className="mx-auto flex max-w-[1280px] flex-col gap-6">
          <Skeleton className="h-14 w-2/3" />
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_340px]">
            <Skeleton className="h-[520px] rounded-[28px]" />
            <Skeleton className="h-[320px] rounded-[28px]" />
          </div>
        </div>
      </div>
    );
  }

  if (showQuery.isError || !showQuery.data) {
    return (
      <div className="mx-auto max-w-xl px-5 py-16">
        <ErrorState
          message={showQuery.error?.message ?? 'Could not load show details.'}
          requestId={
            showQuery.error && 'requestId' in showQuery.error
              ? String(showQuery.error.requestId ?? '')
              : undefined
          }
          onRetry={() => void showQuery.refetch()}
        />
      </div>
    );
  }

  const show = showQuery.data;

  return (
    <main className="min-h-screen px-4 py-5 sm:px-8">
      <div className="mx-auto flex max-w-[1280px] flex-col gap-6">
        {/* Header matching docs/design/Seat selection · dark.png (single row even at 390px) */}
        <header className="flex flex-nowrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <Link
              to={`/movies/${show.movie.id}?city=${encodeURIComponent(show.theater.citySlug)}`}
              aria-label={`Back to ${show.movie.title}`}
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-text transition hover:bg-surface-2"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            </Link>
            <div className="min-w-0 flex-1">
              <DotHeading as="h1" className="truncate text-xl sm:text-3xl">
                {show.movie.title}
              </DotHeading>
              <p className="mt-0.5 truncate text-xs text-muted sm:text-sm">
                {show.theater.name} · {show.screen.name} · {formatShowDateIst(show.startsAt)} ·{' '}
                {formatShowTimeIst(show.startsAt)}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 sm:gap-3">
            {connected ? (
              <div
                data-testid="live-badge"
                className="hidden items-center gap-2 rounded-full border border-line bg-surface px-3.5 py-2 text-xs font-medium text-text sm:inline-flex"
              >
                <span
                  className="cb-animate-blink h-2 w-2 shrink-0 rounded-full bg-green"
                  aria-hidden="true"
                />
                <span>
                  Live
                  {viewers !== null
                    ? ` · ${viewers} ${viewers === 1 ? 'person' : 'people'} on this show`
                    : ''}
                </span>
              </div>
            ) : (
              <div
                data-testid="live-badge"
                className="hidden items-center gap-2 rounded-full border border-line bg-surface px-3.5 py-2 text-xs font-medium text-muted sm:inline-flex"
              >
                <span className="h-2 w-2 shrink-0 rounded-full bg-muted" aria-hidden="true" />
                <span>Reconnecting…</span>
              </div>
            )}
            <ThemeToggle />
          </div>
        </header>

        {/* Compact mobile live badge row */}
        <div className="sm:hidden">
          {connected ? (
            <div className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1.5 text-xs font-medium text-text">
              <span
                className="cb-animate-blink h-2 w-2 shrink-0 rounded-full bg-green"
                aria-hidden="true"
              />
              <span>
                Live
                {viewers !== null
                  ? ` · ${viewers} ${viewers === 1 ? 'person' : 'people'} on this show`
                  : ''}
              </span>
            </div>
          ) : (
            <div className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1.5 text-xs font-medium text-muted">
              <span className="h-2 w-2 shrink-0 rounded-full bg-muted" aria-hidden="true" />
              <span>Reconnecting…</span>
            </div>
          )}
        </div>

        {/* Main 2-column layout */}
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
          <SeatMap
            layout={show.screen.layout}
            tiers={show.tiers}
            bookedSet={bookedSet}
            heldSet={heldSet}
            selectedSet={selectedSet}
            shakingSet={shakingSet}
            fadingSet={fadingSeats}
            onToggleSeat={handleToggleSeat}
          />

          {/* Right panel: Summary / Active Hold / Expired + live feed */}
          <aside className="flex flex-col gap-4 lg:sticky lg:top-6">
            {isExpired ? (
              <Card radius="lg" className="flex flex-col gap-4 p-6">
                <DotHeading as="h2" tone="red" className="text-2xl">
                  YOUR HOLD EXPIRED
                </DotHeading>
                <p className="text-sm text-muted">Those seats are back on sale.</p>
                <Button variant="primary" size="lg" onClick={handlePickAgain} className="w-full">
                  Pick seats again
                </Button>
              </Card>
            ) : activeHold ? (
              <Card radius="lg" className="flex flex-col gap-5 p-6">
                {activeHold.note ? (
                  <p className="rounded-[12px] border border-amber/40 bg-amber/10 px-3 py-2 text-xs text-amber">
                    {activeHold.note}
                  </p>
                ) : null}

                <HoldTimer
                  expiresAt={activeHold.expiresAt}
                  serverNow={activeHold.serverNow}
                  onExpire={handleExpire}
                />

                <div className="flex flex-wrap gap-2">
                  {activeHold.seats.map((seat) => (
                    <span
                      key={seat.code}
                      className="inline-flex h-10 min-w-[44px] items-center justify-center rounded-[12px] border border-line-strong bg-bg px-3 font-dot text-lg font-black text-text"
                    >
                      {seat.code}
                    </span>
                  ))}
                </div>

                <div className="flex items-baseline justify-between border-t border-line pt-4">
                  <span className="text-sm font-medium text-text">Total</span>
                  <span className="font-dot text-2xl font-black text-text">
                    {formatRupees(activeHold.totalPaise)}
                  </span>
                </div>

                <div className="flex flex-col gap-2.5">
                  <Button asChild variant="accent" size="lg" className="w-full">
                    <Link to={`/checkout/${activeHold.bookingId}`}>Continue to payment</Link>
                  </Button>
                  <Button
                    variant="outline"
                    size="md"
                    disabled={releasing}
                    onClick={() => void releaseHold(activeHold.bookingId)}
                    className="w-full"
                  >
                    {releasing ? 'Releasing…' : 'Release seats'}
                  </Button>
                </div>
              </Card>
            ) : (
              <Card radius="lg" className="flex flex-col gap-5 p-6">
                <p className="font-mono text-xs uppercase tracking-[0.18em] text-muted">
                  Your seats
                </p>

                {selectedSeats.length > 0 ? (
                  <>
                    <div className="flex flex-wrap gap-2">
                      {selectedSeats.map((code) => (
                        <span
                          key={code}
                          className="inline-flex h-10 min-w-[44px] items-center justify-center rounded-[12px] border border-line-strong bg-bg px-3 font-dot text-lg font-black text-text"
                        >
                          {code}
                        </span>
                      ))}
                    </div>

                    <div className="flex flex-col gap-2 text-sm">
                      {selectionSummary.groups.map((g) => (
                        <div key={g.tier} className="flex items-center justify-between gap-2">
                          <span className="text-muted">
                            {g.seats.join(', ')} · {g.tier} × {g.seats.length}
                          </span>
                          <span className="font-medium text-text">
                            {formatRupees(g.pricePaise * g.seats.length)}
                          </span>
                        </div>
                      ))}
                    </div>

                    <div className="flex items-baseline justify-between border-t border-line pt-4">
                      <span className="text-sm font-medium text-text">Total</span>
                      <span className="font-dot text-2xl font-black text-text">
                        {formatRupees(selectionSummary.totalPaise)}
                      </span>
                    </div>
                  </>
                ) : (
                  <p className="py-4 text-sm text-muted">
                    Select up to {MAX_SELECTED_SEATS} available seats on the map to continue.
                  </p>
                )}

                <Button
                  variant="accent"
                  size="lg"
                  disabled={selectedSeats.length === 0 || holding}
                  onClick={() => void handleHoldClick()}
                  className="w-full"
                >
                  {holding ? 'Holding seats…' : 'Hold seats'}
                </Button>

                <div className="flex items-start gap-2 text-xs leading-relaxed text-muted">
                  <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <p>
                    Seats are held for 5 minutes. If you don&apos;t pay in time, they go back on
                    sale.
                  </p>
                </div>
              </Card>
            )}

            {/* Dashed live feed box matching docs/design/Seat selection · dark.png */}
            <div
              data-testid="live-feed"
              className="rounded-[20px] border border-dashed border-line-strong bg-surface/60 p-4 font-mono text-[11px]"
            >
              <div className="mb-2.5 flex items-center justify-between text-muted">
                <span className="uppercase tracking-[0.14em]">live feed</span>
                <span className={connected ? 'text-green' : 'text-muted'}>
                  {connected ? 'ws' : 'polling'}
                </span>
              </div>
              {feed.length === 0 ? (
                <p className="text-muted">Waiting for live seat activity…</p>
              ) : (
                <ul className="flex flex-col gap-1.5" aria-label="Live seat activity">
                  {feed.map((entry) => (
                    <li key={entry.id} className="flex items-baseline gap-2.5 text-muted">
                      <span className="shrink-0 tabular-nums">{formatLocalFeedTime(entry.at)}</span>
                      <span
                        className={[
                          'shrink-0 font-semibold',
                          entry.type === 'seat.locked'
                            ? 'text-amber'
                            : entry.type === 'seat.booked'
                              ? 'text-green'
                              : 'text-cyan',
                        ].join(' ')}
                      >
                        {entry.type}
                      </span>
                      <span className="truncate text-text">{entry.seats.join(' ')}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </aside>
        </div>
      </div>
    </main>
  );
}
