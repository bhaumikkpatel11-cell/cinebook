import { useQuery } from '@tanstack/react-query';
import { Button, Card, DotHeading, Skeleton } from '@/design/components';
import { apiFetch } from '@/lib/api/client';
import { formatShowTimeIst } from '@/lib/format';
import {
  AdminBookingStatsSchema,
  AdminConflictsSchema,
  AdminHealthSchema,
  AdminPaymentStatsSchema,
  AdminShowsListSchema,
  AdminShowStatsMapSchema,
  AdminStreamsSchema,
  formatCompactRupees,
  getTodayIstDateInput,
} from './types';

function ConflictDotChart({
  data,
  maxDots = 12,
}: {
  data: Array<{ label: string; value: number }>;
  maxDots?: number;
}) {
  const maxVal = Math.max(1, ...data.map((d) => d.value));
  const summary = data.map((d) => `${d.label}: ${d.value}`).join(', ');
  return (
    <div
      role="img"
      aria-label={`Seat lock conflicts per minute over the last 32 minutes. ${summary}`}
      className="grid w-full items-end gap-1 pb-1"
      style={{ gridTemplateColumns: `repeat(${Math.max(1, data.length)}, minmax(0, 1fr))` }}
    >
      {data.map((datum, colIdx) => {
        const activeCount =
          datum.value > 0 ? Math.max(1, Math.round((datum.value / maxVal) * maxDots)) : 0;
        const showLabel =
          colIdx === 0 || colIdx === data.length - 1 || colIdx % 4 === 0 || datum.value === maxVal;
        return (
          <div
            key={`${datum.label}-${colIdx}`}
            title={`${datum.label}: ${datum.value} conflicts`}
            className="flex min-w-0 flex-col items-center gap-1.5"
          >
            <div className="flex w-full flex-col-reverse items-center gap-[3px]">
              {Array.from({ length: maxDots }, (_, idx) => {
                const active = idx < activeCount;
                const level = (idx + 1) / maxDots;
                const color = !active
                  ? 'var(--cb-surface-2)'
                  : level > 0.78
                    ? 'var(--cb-red)'
                    : level > 0.45
                      ? 'var(--cb-amber)'
                      : 'var(--cb-cyan)';
                return (
                  <span
                    key={idx}
                    className="h-2.5 w-full max-w-3.5 rounded-full"
                    style={{ backgroundColor: color }}
                  />
                );
              })}
            </div>
            <span className="h-3.5 font-mono text-[10px] leading-none text-muted">
              {showLabel ? datum.label : ''}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function OccupancyDots({ sold, capacity }: { sold: number; capacity: number }) {
  const pct = capacity > 0 ? Math.min(100, Math.round((sold / capacity) * 100)) : 0;
  const filled = Math.round(pct / 10);
  const dotColor = pct >= 85 ? 'bg-amber' : 'bg-green';
  return (
    <div className="flex items-center gap-2.5">
      <div className="flex items-center gap-1" aria-hidden="true">
        {Array.from({ length: 10 }, (_, idx) => (
          <span
            key={idx}
            className={['h-2 w-2 rounded-full', idx < filled ? dotColor : 'bg-surface-2'].join(' ')}
          />
        ))}
      </div>
      <span className="font-mono text-xs tabular-nums text-muted">{pct}%</span>
    </div>
  );
}

export function OverviewSection({ onNewShow }: { onNewShow: () => void }) {
  const todayIst = getTodayIstDateInput();
  const displayDate = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date());

  const bookingStatsQuery = useQuery({
    queryKey: ['admin', 'booking-stats'],
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
    queryFn: ({ signal }) => apiFetch('/admin/stats', { schema: AdminBookingStatsSchema, signal }),
  });

  const paymentStatsQuery = useQuery({
    queryKey: ['admin', 'payment-stats'],
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
    queryFn: ({ signal }) =>
      apiFetch('/admin/payments/stats', { schema: AdminPaymentStatsSchema, signal }),
  });

  const conflictsQuery = useQuery({
    queryKey: ['admin', 'conflicts'],
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
    queryFn: ({ signal }) =>
      apiFetch('/admin/stats/conflicts?minutes=32', { schema: AdminConflictsSchema, signal }),
  });

  const healthQuery = useQuery({
    queryKey: ['admin', 'health'],
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
    queryFn: ({ signal }) => apiFetch('/admin/health', { schema: AdminHealthSchema, signal }),
  });

  const streamsQuery = useQuery({
    queryKey: ['admin', 'streams'],
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
    queryFn: ({ signal }) =>
      apiFetch('/admin/system/streams', { schema: AdminStreamsSchema, signal }),
  });

  const showsQuery = useQuery({
    queryKey: ['admin', 'shows-today', todayIst],
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
    queryFn: ({ signal }) =>
      apiFetch(`/admin/shows?date=${todayIst}&limit=20`, { schema: AdminShowsListSchema, signal }),
  });

  const todayShows = showsQuery.data?.items ?? [];
  const showIds = todayShows.map((s) => s.id);

  const showStatsQuery = useQuery({
    queryKey: ['admin', 'shows-stats', showIds.join(',')],
    enabled: showIds.length > 0,
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
    queryFn: ({ signal }) =>
      apiFetch(`/admin/shows/stats?showIds=${encodeURIComponent(showIds.join(','))}`, {
        schema: AdminShowStatsMapSchema,
        signal,
      }),
  });

  const maxLag = (streamsQuery.data?.streams ?? [])
    .flatMap((s) => s.groups)
    .reduce((max, g) => Math.max(max, g.lag), 0);
  const dlqLength = streamsQuery.data?.dlqLength ?? 0;

  const conflictBuckets = conflictsQuery.data?.buckets ?? [];
  const conflictChartData = conflictBuckets.map((b) => ({
    label: b.label.slice(-2),
    value: b.count,
  }));

  const serviceEntries = Object.entries(healthQuery.data ?? {});
  const totalRepairs = paymentStatsQuery.data
    ? paymentStatsQuery.data.reconciled.rule1 +
      paymentStatsQuery.data.reconciled.rule2 +
      paymentStatsQuery.data.reconciled.rule3
    : 0;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <DotHeading as="h1" className="text-3xl sm:text-4xl">
            OVERVIEW
          </DotHeading>
          <p className="mt-1 text-xs text-muted">
            {displayDate} · all theaters · refreshed every 5 s
          </p>
        </div>
        <Button variant="primary" size="md" onClick={onNewShow}>
          + New show
        </Button>
      </div>

      {/* 4 KPI tiles */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card radius="md" className="p-5">
          <div className="text-xs text-muted">Bookings today</div>
          <div className="font-dot mt-2 text-4xl font-black text-text">
            {bookingStatsQuery.data
              ? bookingStatsQuery.data.bookingsToday.toLocaleString('en-IN')
              : '—'}
          </div>
          <div className="mt-1.5 text-xs text-green">
            {bookingStatsQuery.data
              ? `${bookingStatsQuery.data.ticketsToday} tickets confirmed`
              : 'Loading…'}
          </div>
        </Card>

        <Card radius="md" className="p-5">
          <div className="text-xs text-muted">Revenue today</div>
          <div className="font-dot mt-2 text-4xl font-black text-text">
            {paymentStatsQuery.data
              ? formatCompactRupees(paymentStatsQuery.data.revenueTodayPaise)
              : '—'}
          </div>
          <div className="mt-1.5 text-xs text-green">
            {paymentStatsQuery.data
              ? `${paymentStatsQuery.data.paymentsToday.succeeded} succeeded · ${paymentStatsQuery.data.paymentsToday.refunded} refunded`
              : 'Loading…'}
          </div>
        </Card>

        <Card radius="md" className="p-5">
          <div className="text-xs text-muted">Active seat holds</div>
          <div className="font-dot mt-2 text-4xl font-black text-text">
            {bookingStatsQuery.data ? bookingStatsQuery.data.activeHolds : '—'}
          </div>
          <div className="mt-1.5 text-xs text-muted">5 min TTL each</div>
        </Card>

        <Card radius="md" className="p-5">
          <div className="text-xs text-muted">Event stream lag</div>
          <div className="font-dot mt-2 text-4xl font-black text-text">
            {streamsQuery.data ? `${maxLag}` : '—'}
          </div>
          <div className="mt-1.5 text-xs text-muted">
            dead-letter: {dlqLength}
            {bookingStatsQuery.data?.outboxLagMs
              ? ` · outbox ${bookingStatsQuery.data.outboxLagMs} ms`
              : ''}
          </div>
        </Card>
      </div>

      {/* Middle row: Conflict DotBarChart + Services */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)]">
        <Card radius="md" className="flex min-w-0 flex-col gap-4 p-5">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold text-text">Seat lock conflicts per minute</h2>
            <span className="font-mono text-xs text-muted">
              last 32 min · peak {conflictsQuery.data?.peak ?? 0}
            </span>
          </div>
          {conflictsQuery.isLoading ? (
            <Skeleton className="h-[180px] w-full" />
          ) : (
            <ConflictDotChart data={conflictChartData} maxDots={12} />
          )}
        </Card>

        <Card radius="md" className="flex min-w-0 flex-col gap-3 p-5">
          <h2 className="text-sm font-semibold text-text">Services</h2>
          {healthQuery.isLoading ? (
            <Skeleton className="h-[180px] w-full" />
          ) : (
            <ul className="flex flex-col gap-2.5 text-xs">
              {serviceEntries.map(([name, info]) => {
                const healthyCount = info.replicas
                  ? info.replicas.filter((r) => r.status === 'ok').length
                  : info.status === 'ok'
                    ? 1
                    : 0;
                const totalCount = info.replicas ? info.replicas.length : 1;
                const dotClass =
                  info.status === 'ok'
                    ? healthyCount === totalCount
                      ? 'bg-green'
                      : 'bg-amber'
                    : 'bg-red';
                const extraNote =
                  name === 'payment-worker'
                    ? `${totalRepairs} repair${totalRepairs === 1 ? '' : 's'} total`
                    : `${info.latencyMs} ms`;
                return (
                  <li key={name} className="flex items-center justify-between gap-3">
                    <span className="flex items-center gap-2 font-mono text-text">
                      <span className={`h-2 w-2 rounded-full ${dotClass}`} aria-hidden="true" />
                      {name}
                      {totalCount > 1 ? ` ×${totalCount}` : ''}
                    </span>
                    <span className="font-mono text-muted">{extraNote}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>

      {/* Today's shows table */}
      <Card radius="md" className="min-w-0 p-5">
        <h2 className="mb-4 text-sm font-semibold text-text">Today&apos;s shows</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-line text-muted">
                <th className="pb-2.5 pr-4 font-medium">Movie</th>
                <th className="pb-2.5 pr-4 font-medium">Theater</th>
                <th className="pb-2.5 pr-4 font-medium">Time</th>
                <th className="pb-2.5 pr-4 font-medium">Occupancy</th>
                <th className="pb-2.5 pr-4 font-medium">Active holds</th>
                <th className="pb-2.5 text-right font-medium">Revenue</th>
              </tr>
            </thead>
            <tbody>
              {todayShows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-muted">
                    {showsQuery.isLoading ? 'Loading shows…' : 'No shows scheduled today.'}
                  </td>
                </tr>
              ) : (
                todayShows.map((show) => {
                  const st = showStatsQuery.data?.[show.id] ?? {
                    sold: 0,
                    held: 0,
                    revenuePaise: 0,
                  };
                  return (
                    <tr key={show.id} className="border-b border-line/60 last:border-b-0">
                      <td className="py-3 pr-4 font-semibold text-text">{show.movieTitle}</td>
                      <td className="py-3 pr-4 text-muted">
                        {show.theaterName} · {show.screenName}
                      </td>
                      <td className="py-3 pr-4 text-muted">{formatShowTimeIst(show.startsAt)}</td>
                      <td className="py-3 pr-4">
                        <OccupancyDots sold={st.sold} capacity={show.screenCapacity} />
                      </td>
                      <td className="py-3 pr-4 font-mono text-text">{st.held}</td>
                      <td className="py-3 text-right font-mono font-semibold text-text">
                        {formatCompactRupees(st.revenuePaise)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
