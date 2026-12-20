import { useEffect, useMemo, useRef, useState } from 'react';
import { BookingDto } from '@cinebook/contracts/booking';
import { ShowDetail } from '@cinebook/contracts/catalog';
import { PaymentDto, type PaymentScenario } from '@cinebook/contracts/payment';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, Clock } from 'lucide-react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { z } from 'zod';
import { ThemeToggle } from '@/app/layout/ThemeToggle';
import {
  Button,
  Card,
  DotHeading,
  DotPoster,
  ErrorState,
  HoldTimer,
  Spinner,
  useToastStore,
} from '@/design/components';
import { apiFetch } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';
import { formatRupees, formatShowTimeIst } from '@/lib/format';
import { formatShowDateIst } from '@/features/bookings/utils';
import { useHoldStore } from '@/lib/hold/store';
import { useCheckoutPayment } from './useCheckoutPayment';

const PaymentItemSchema = PaymentDto.extend({ currency: z.string() });
const PaymentListResponse = z.object({ items: z.array(PaymentItemSchema) });

const SCENARIOS: Array<{
  id: PaymentScenario;
  title: string;
  description: string;
}> = [
  {
    id: 'ok',
    title: 'Pay successfully',
    description: 'Booking is confirmed and your ticket is emailed',
  },
  {
    id: 'fail',
    title: 'Card declined',
    description: 'Booking fails and the seats are released',
  },
  {
    id: 'slow',
    title: 'Slow bank (8 s)',
    description: 'The confirmation arrives late; your hold keeps the seats',
  },
  {
    id: 'dupe',
    title: 'Duplicate confirmation × 5',
    description: 'The provider retries; you are charged exactly once',
  },
  {
    id: 'lost',
    title: 'Lost confirmation',
    description:
      'The provider never tells us; our reconciliation job recovers it within about a minute',
  },
];

function formatServerTimeIst(iso: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(iso));
}

function formatSeatList(codes: string[]): string {
  if (codes.length <= 1) return codes[0] ?? '';
  if (codes.length === 2) return `${codes[0]} and ${codes[1]}`;
  return `${codes.slice(0, -1).join(', ')} and ${codes[codes.length - 1]}`;
}

export default function CheckoutPage() {
  const { bookingId = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const clearHold = useHoldStore((s) => s.clearHold);
  const pushToast = useToastStore((s) => s.push);

  const [scenario, setScenario] = useState<PaymentScenario>('ok');
  const [releasing, setReleasing] = useState(false);
  const radioRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const resumedRef = useRef(false);

  const bookingQuery = useQuery({
    queryKey: ['booking', bookingId],
    enabled: Boolean(bookingId),
    queryFn: ({ signal }) => apiFetch(`/bookings/${bookingId}`, { schema: BookingDto, signal }),
  });

  const showId = bookingQuery.data?.showId ?? '';
  const showQuery = useQuery({
    queryKey: ['show', showId],
    enabled: Boolean(showId),
    queryFn: ({ signal }) => apiFetch(`/shows/${showId}`, { schema: ShowDetail, signal }),
  });

  const paymentsQuery = useQuery({
    queryKey: ['payments', bookingId],
    enabled: Boolean(bookingId),
    queryFn: ({ signal }) =>
      apiFetch(`/payments?bookingId=${encodeURIComponent(bookingId)}`, {
        schema: PaymentListResponse,
        signal,
      }),
  });

  const pay = useCheckoutPayment({
    bookingId,
    onConfirmed: () => {
      if (showId) clearHold(showId);
      void queryClient.invalidateQueries({ queryKey: ['my-bookings'] });
      void queryClient.invalidateQueries({ queryKey: ['booking', bookingId] });
      pushToast('Booking confirmed! Your ticket is ready.', 'success');
      navigate(`/bookings/${bookingId}`, { replace: true });
    },
    onTerminalState: (nextPhase) => {
      // Always refetch so the system telemetry box never displays a stale PENDING status.
      void bookingQuery.refetch();
      void queryClient.invalidateQueries({ queryKey: ['my-bookings'] });
      if (
        showId &&
        (nextPhase === 'confirmed' ||
          nextPhase === 'declined' ||
          nextPhase === 'expired' ||
          nextPhase === 'late_refund')
      ) {
        clearHold(showId);
      }
    },
    onBookingStateChange: () => {
      void bookingQuery.refetch();
    },
  });

  // Resume an existing live payment on reload when returning to checkout.
  useEffect(() => {
    if (resumedRef.current) return;
    const booking = bookingQuery.data;
    const items = paymentsQuery.data?.items ?? [];
    if (!booking || booking.status !== 'PENDING' || items.length === 0) return;

    const live = items.find((p) => p.status !== 'FAILED');
    if (live) {
      resumedRef.current = true;
      pay.resumeExistingPayment(live);
    }
  }, [bookingQuery.data, paymentsQuery.data, pay]);

  const tierBreakdown = useMemo(() => {
    const seats = bookingQuery.data?.seats ?? [];
    const map = new Map<string, { tier: string; codes: string[]; subtotalPaise: number }>();
    for (const s of seats) {
      const entry = map.get(s.tier) ?? { tier: s.tier, codes: [], subtotalPaise: 0 };
      entry.codes.push(s.code);
      entry.subtotalPaise += s.pricePaise;
      map.set(s.tier, entry);
    }
    return Array.from(map.values());
  }, [bookingQuery.data?.seats]);

  const handleRadioKeyDown = (idx: number, e: React.KeyboardEvent) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      nextIdx = (idx + 1) % SCENARIOS.length;
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      nextIdx = (idx - 1 + SCENARIOS.length) % SCENARIOS.length;
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = SCENARIOS.length - 1;
    }
    if (nextIdx !== null) {
      e.preventDefault();
      setScenario(SCENARIOS[nextIdx]!.id);
      radioRefs.current[nextIdx]?.focus();
    }
  };

  const handleRelease = async () => {
    if (!bookingQuery.data) return;
    setReleasing(true);
    try {
      await apiFetch(`/bookings/${bookingId}/hold`, { method: 'DELETE' });
      clearHold(bookingQuery.data.showId);
      void queryClient.invalidateQueries({ queryKey: ['show-seats', bookingQuery.data.showId] });
      pushToast('Seats released', 'success');
      navigate(`/shows/${bookingQuery.data.showId}/seats`);
    } catch (err) {
      pushToast(err instanceof ApiError ? err.message : 'Could not release seats.', 'error');
    } finally {
      setReleasing(false);
    }
  };

  if (bookingQuery.isLoading || (showId && showQuery.isLoading)) {
    return (
      <main className="flex min-h-screen items-center justify-center">
        <Spinner label="Loading checkout…" />
      </main>
    );
  }

  if (bookingQuery.isError || !bookingQuery.data) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-16">
        <ErrorState
          message={bookingQuery.error?.message ?? 'Could not load booking.'}
          onRetry={() => void bookingQuery.refetch()}
        />
      </main>
    );
  }

  const booking = bookingQuery.data;
  const isPostPayOutcome =
    pay.phase === 'declined' ||
    pay.phase === 'late_refund' ||
    pay.phase === 'timeout' ||
    pay.phase === 'expired';

  // Redirect non-PENDING bookings straight to the ticket/status page unless showing a live outcome panel.
  if (booking.status !== 'PENDING' && !isPostPayOutcome) {
    return <Navigate to={`/bookings/${booking.id}`} replace />;
  }

  const show = showQuery.data;
  const seatCodes = booking.seats.map((s) => s.code);
  const totalFormatted = formatRupees(booking.totalPaise);
  const seatPageUrl = `/shows/${booking.showId}/seats`;

  return (
    <main className="min-h-screen px-4 py-5 sm:px-8">
      <div className="mx-auto flex max-w-[1180px] flex-col gap-6">
        {/* Header */}
        <header className="flex flex-nowrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3.5">
            <Link
              to={seatPageUrl}
              aria-label="Back to seat selection"
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-text transition hover:bg-surface-2"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            </Link>
            <DotHeading as="h1" className="truncate text-2xl sm:text-3xl">
              CHECKOUT
            </DotHeading>
          </div>
          <div className="shrink-0">
            <ThemeToggle />
          </div>
        </header>

        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[1fr_360px]">
          {/* Left column: Hold countdown + Pay with / Processing / Outcome */}
          <div className="flex flex-col gap-6">
            {pay.phase === 'expired' ? (
              <Card radius="lg" className="flex flex-col items-start gap-4 p-8">
                <DotHeading as="h2" tone="red" className="text-3xl">
                  YOUR HOLD EXPIRED
                </DotHeading>
                <p className="text-sm text-muted">
                  Those seats are back on sale. Pick seats again to start a new hold.
                </p>
                <Link to={seatPageUrl}>
                  <Button variant="accent" size="lg">
                    Pick seats again
                  </Button>
                </Link>
              </Card>
            ) : pay.phase === 'declined' ? (
              <Card radius="lg" className="flex flex-col items-start gap-4 p-8">
                <DotHeading as="h2" tone="red" className="text-3xl">
                  PAYMENT DECLINED
                </DotHeading>
                <p className="text-sm text-muted">Your seats were released.</p>
                <Link to={seatPageUrl}>
                  <Button variant="accent" size="lg">
                    Pick seats again
                  </Button>
                </Link>
              </Card>
            ) : pay.phase === 'late_refund' ? (
              <Card radius="lg" className="flex flex-col items-start gap-4 p-8">
                <DotHeading as="h2" tone="red" className="text-2xl sm:text-3xl">
                  YOUR HOLD EXPIRED BEFORE THE PAYMENT ARRIVED
                </DotHeading>
                <p className="text-sm text-muted">
                  We&apos;re refunding {totalFormatted} automatically.
                </p>
                <Link to={`/bookings/${booking.id}`}>
                  <Button variant="outline" size="lg">
                    View booking
                  </Button>
                </Link>
              </Card>
            ) : pay.phase === 'timeout' ? (
              <Card radius="lg" className="flex flex-col items-start gap-4 p-8">
                <DotHeading as="h2" className="text-2xl">
                  STILL WAITING FOR THE BANK
                </DotHeading>
                <p className="text-sm text-muted">
                  Still waiting for the bank. We&apos;ll email you when it&apos;s confirmed.
                </p>
                <Link to="/bookings">
                  <Button variant="outline" size="lg">
                    My bookings
                  </Button>
                </Link>
              </Card>
            ) : (
              <>
                {/* Large Hold Countdown Card */}
                <Card radius="lg" className="flex flex-col gap-5 p-6 sm:p-7">
                  <p className="text-xs font-medium uppercase tracking-widest text-muted">
                    Seats held for you
                  </p>
                  <div className="grid grid-cols-1 items-center gap-5 sm:grid-cols-[auto_1fr]">
                    <div className="sm:min-w-[260px] [&_span[data-testid='hold-timer-digits']]:text-6xl sm:[&_span[data-testid='hold-timer-digits']]:text-[76px] [&>div>div:first-child>span:first-child]:hidden">
                      <HoldTimer
                        expiresAt={booking.expiresAt}
                        onExpire={() => {
                          if (pay.phase === 'idle' || pay.phase === 'provider_unavailable') {
                            pay.setPhase('expired');
                          }
                        }}
                      />
                    </div>
                    <p className="text-sm leading-relaxed text-muted">
                      Pay before the timer runs out, or seats{' '}
                      <span className="font-mono text-text">{formatSeatList(seatCodes)}</span> go
                      back on sale.
                    </p>
                  </div>
                </Card>

                {/* Pay With / Processing Card */}
                {pay.phase === 'processing' ? (
                  <Card radius="lg" className="flex flex-col gap-5 p-6 sm:p-8">
                    <div className="flex items-center justify-between gap-3">
                      <DotHeading as="h2" className="text-2xl">
                        PROCESSING PAYMENT
                      </DotHeading>
                      <span className="rounded-full border border-cyan/50 bg-cyan/10 px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-cyan">
                        Live
                      </span>
                    </div>

                    <ol className="flex flex-col gap-4">
                      {[
                        { num: 1, label: 'Payment created', active: false, done: pay.step > 1 },
                        {
                          num: 2,
                          label: 'Waiting for bank confirmation…',
                          active: pay.step === 2 && !pay.recoveringViaReconcile,
                          done: pay.step > 2 || pay.recoveringViaReconcile,
                        },
                        ...(pay.recoveringViaReconcile
                          ? [
                              {
                                num: 2.5,
                                label: 'Recovering via reconciliation…',
                                active: pay.recoveringViaReconcile && pay.step < 3,
                                done: pay.step >= 3,
                              },
                            ]
                          : []),
                        {
                          num: 3,
                          label: 'Booking confirmed',
                          active: false,
                          done: pay.step >= 3,
                        },
                      ].map((item) => {
                        const done = item.done;
                        const active = item.active;
                        return (
                          <li
                            key={item.num}
                            className="flex items-center gap-3 rounded-[14px] border border-line bg-bg/50 px-4 py-3.5"
                          >
                            {done ? (
                              <CheckCircle2 className="h-5 w-5 shrink-0 text-green" aria-hidden />
                            ) : active ? (
                              <span
                                className="cb-animate-blink h-3.5 w-3.5 shrink-0 rounded-full bg-cyan"
                                aria-hidden
                              />
                            ) : (
                              <Clock className="h-4 w-4 shrink-0 text-muted" aria-hidden />
                            )}
                            <span
                              className={[
                                'text-sm font-medium',
                                done ? 'text-green' : active ? 'text-text' : 'text-muted',
                              ].join(' ')}
                            >
                              {item.label}
                            </span>
                          </li>
                        );
                      })}
                    </ol>
                  </Card>
                ) : (
                  <Card radius="lg" className="flex flex-col gap-5 p-6 sm:p-7">
                    <div className="flex items-center justify-between gap-3">
                      <DotHeading as="h2" className="text-2xl">
                        PAY WITH
                      </DotHeading>
                      <span className="rounded-full border border-amber/70 bg-amber/10 px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-[#7d5200] [[data-theme=dark]_&]:text-amber">
                        Test mode
                      </span>
                    </div>

                    <div
                      role="radiogroup"
                      aria-label="Simulated payment outcome"
                      className="flex flex-col gap-3"
                    >
                      {SCENARIOS.map((opt, idx) => {
                        const selected = scenario === opt.id;
                        return (
                          <button
                            key={opt.id}
                            ref={(el) => {
                              radioRefs.current[idx] = el;
                            }}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            tabIndex={selected ? 0 : -1}
                            onClick={() => setScenario(opt.id)}
                            onKeyDown={(e) => handleRadioKeyDown(idx, e)}
                            className={[
                              'flex min-h-[60px] w-full cursor-pointer items-center gap-3.5 rounded-[16px] border px-4 py-3 text-left transition',
                              selected
                                ? 'border-line-strong bg-surface-2'
                                : 'border-line bg-bg/40 hover:border-line-strong',
                            ].join(' ')}
                          >
                            <span
                              aria-hidden="true"
                              className={[
                                'flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2',
                                selected ? 'border-green' : 'border-muted/60',
                              ].join(' ')}
                            >
                              {selected ? (
                                <span className="h-2.5 w-2.5 rounded-full bg-green" />
                              ) : null}
                            </span>
                            <span className="flex flex-col">
                              <span className="text-sm font-semibold text-text">{opt.title}</span>
                              <span className="text-xs text-muted">{opt.description}</span>
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {pay.errorMessage ? (
                      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-red/50 bg-red/10 px-4 py-3 text-xs text-red">
                        <span>{pay.errorMessage}</span>
                        {pay.phase === 'provider_unavailable' ? (
                          <Button
                            variant="outline"
                            size="md"
                            onClick={() => void pay.submit(scenario)}
                          >
                            Retry
                          </Button>
                        ) : null}
                      </div>
                    ) : null}

                    <p className="text-xs leading-relaxed text-muted">
                      CineBook uses a simulated payment provider, so no real money moves.
                    </p>
                  </Card>
                )}
              </>
            )}
          </div>

          {/* Right aside: Summary + Actions + System box */}
          <aside className="lg:sticky lg:top-6">
            <Card radius="lg" className="flex flex-col gap-5 p-6">
              {show ? (
                <div className="flex items-start gap-3.5">
                  <div className="w-[62px] shrink-0 overflow-hidden rounded-[12px]">
                    <DotPoster
                      movieId={show.movie.id}
                      title={show.movie.title}
                      posterUrl={show.movie.posterUrl}
                      compact
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <DotHeading as="h2" className="text-lg">
                      {show.movie.title}
                    </DotHeading>
                    <p className="mt-1 text-xs text-muted">
                      {formatShowDateIst(show.startsAt)} · {formatShowTimeIst(show.startsAt)}
                    </p>
                    <p className="mt-0.5 text-xs text-muted">
                      {show.theater.name} · {show.screen.name}
                    </p>
                  </div>
                </div>
              ) : null}

              <div className="flex flex-col gap-2 border-y border-line py-4">
                {tierBreakdown.map((item) => (
                  <div key={item.tier} className="flex items-baseline justify-between text-xs">
                    <span className="text-muted">
                      {item.codes.join(', ')} · {item.tier} × {item.codes.length}
                    </span>
                    <span className="font-mono text-text">{formatRupees(item.subtotalPaise)}</span>
                  </div>
                ))}
              </div>

              <div className="flex items-baseline justify-between">
                <span className="text-sm font-semibold text-text">Total</span>
                <span className="font-dot text-3xl font-black text-text">{totalFormatted}</span>
              </div>

              {!isPostPayOutcome ? (
                <div className="flex flex-col gap-2.5">
                  <Button
                    variant="accent"
                    size="lg"
                    disabled={pay.phase === 'processing' || pay.phase === 'submitting'}
                    onClick={() => void pay.submit(scenario)}
                    className="w-full"
                  >
                    {pay.phase === 'submitting' ? 'Starting payment…' : `Pay ${totalFormatted}`}
                  </Button>
                  <Button
                    variant="outline"
                    size="lg"
                    disabled={releasing || pay.phase === 'processing' || pay.phase === 'submitting'}
                    onClick={() => void handleRelease()}
                    className="w-full"
                  >
                    {releasing ? 'Releasing…' : 'Release seats'}
                  </Button>
                </div>
              ) : null}

              {/* Real system telemetry box */}
              <div className="rounded-[12px] border border-line bg-bg/60 p-3 font-mono text-[11px] leading-relaxed text-muted">
                <div>
                  booking · <span className="text-text">{booking.status}</span>
                </div>
                <div>
                  idempotency-key ·{' '}
                  <span className="text-text">{pay.idempotencyKey.slice(0, 8)}…</span>
                </div>
                <div>
                  expires_at ·{' '}
                  <span className="text-text">{formatServerTimeIst(booking.expiresAt)}</span>{' '}
                  (server)
                </div>
              </div>
            </Card>
          </aside>
        </div>
      </div>
    </main>
  );
}
