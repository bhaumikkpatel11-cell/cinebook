import {
  MyBookingsPage,
  type MyBookingItem,
  type MyBookingsFilter,
} from '@cinebook/contracts/booking';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import {
  Button,
  DotHeading,
  DotPoster,
  EmptyState,
  ErrorState,
  Skeleton,
  StatusBadge,
} from '@/design/components';
import { apiFetch } from '@/lib/api/client';
import { formatRupees, formatShowTimeIst } from '@/lib/format';
import { formatShortCountdown, formatShowDateIst } from './utils';

const TABS: Array<{ id: MyBookingsFilter; label: string }> = [
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'past', label: 'Past' },
  { id: 'cancelled', label: 'Cancelled' },
];

const EMPTY_COPY: Record<MyBookingsFilter, { title: string; description: string }> = {
  upcoming: {
    title: 'No upcoming bookings',
    description: 'Pick a movie and grab your seats to see your tickets here.',
  },
  past: {
    title: 'No past bookings yet',
    description: 'Completed shows you attended will appear in this list.',
  },
  cancelled: {
    title: 'No cancelled bookings',
    description: 'Cancelled, expired, or declined bookings will show up here.',
  },
};

function rowAmountLabel(item: MyBookingItem): string {
  if (item.status === 'CANCELLED') {
    return item.paymentId ? 'Refunded' : 'Not charged';
  }
  if (item.status === 'EXPIRED' || item.status === 'FAILED') {
    return 'Not charged';
  }
  return formatRupees(item.totalPaise);
}

export function BookingsListPanel({
  activeBookingId,
  headingLevel = 'h2',
}: {
  activeBookingId?: string;
  headingLevel?: 'h1' | 'h2';
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = (searchParams.get('tab') ?? 'upcoming').toLowerCase();
  const activeTab: MyBookingsFilter =
    rawTab === 'past' || rawTab === 'cancelled' ? rawTab : 'upcoming';

  const query = useInfiniteQuery({
    queryKey: ['my-bookings', activeTab],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => {
      const qs = new URLSearchParams({ status: activeTab, limit: '10' });
      if (pageParam) qs.set('cursor', pageParam);
      return apiFetch(`/me/bookings?${qs.toString()}`, { schema: MyBookingsPage, signal });
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  const items = query.data?.pages.flatMap((p) => p.items) ?? [];

  const handleTab = (tab: MyBookingsFilter) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', tab);
    setSearchParams(next, { replace: true });
  };

  return (
    <section className="flex flex-col gap-5">
      <DotHeading as={headingLevel} className="text-3xl sm:text-4xl">
        MY BOOKINGS
      </DotHeading>

      {/* Tabs */}
      <div role="tablist" aria-label="Booking history tabs" className="flex flex-wrap gap-2">
        {TABS.map((tab) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => handleTab(tab.id)}
              className={[
                'min-h-[38px] cursor-pointer rounded-full border px-4 py-1.5 text-xs font-semibold transition',
                selected
                  ? 'border-transparent bg-btn text-btn-ink'
                  : 'border-line bg-surface text-muted hover:border-line-strong hover:text-text',
              ].join(' ')}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Rows */}
      {query.isLoading ? (
        <div className="flex flex-col gap-3">
          {Array.from({ length: 3 }, (_, idx) => (
            <Skeleton key={idx} className="h-[88px] w-full rounded-[20px]" />
          ))}
        </div>
      ) : query.isError ? (
        <ErrorState message={query.error.message} onRetry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          title={EMPTY_COPY[activeTab].title}
          description={EMPTY_COPY[activeTab].description}
        />
      ) : (
        <div className="flex flex-col gap-3">
          {items.map((item) => {
            const title = item.movieTitle ?? 'Movie show';
            const theater = item.theaterName ?? 'CineBook theater';
            const tierLabel = item.seats[0]?.tier ?? '';
            const seatList = item.seats.map((s) => s.code).join(', ');
            const isActive = activeBookingId === item.id;
            const pendingTimeLeft =
              item.status === 'PENDING' ? formatShortCountdown(item.expiresAt) : null;

            return (
              <Link
                key={item.id}
                to={`/bookings/${item.id}${searchParams.get('tab') ? `?tab=${activeTab}` : ''}`}
                className={[
                  'flex items-center gap-4 rounded-[20px] border bg-surface p-3.5 transition hover:border-line-strong',
                  isActive ? 'border-green/60' : 'border-line',
                ].join(' ')}
              >
                <div className="w-[52px] shrink-0 overflow-hidden rounded-[10px]">
                  <DotPoster movieId={title} title={title} compact className="rounded-[10px]" />
                </div>

                <div className="min-w-0 flex-1">
                  <div className="font-dot truncate text-base font-black uppercase text-text">
                    {title}
                  </div>
                  <div className="mt-0.5 truncate text-xs text-muted">
                    {formatShowDateIst(item.showStartsAt)} · {formatShowTimeIst(item.showStartsAt)}{' '}
                    · {theater}
                  </div>
                  <div className="mt-0.5 truncate text-xs text-muted">
                    {seatList}
                    {tierLabel ? ` · ${tierLabel}` : ''}
                    {pendingTimeLeft ? (
                      <span className="ml-2 font-mono text-cyan">
                        Complete payment · {pendingTimeLeft} left
                      </span>
                    ) : null}
                  </div>
                </div>

                <div className="flex shrink-0 flex-col items-end gap-1.5">
                  <StatusBadge status={item.status} />
                  <span className="font-mono text-xs font-semibold text-text">
                    {rowAmountLabel(item)}
                  </span>
                </div>
              </Link>
            );
          })}

          {query.hasNextPage ? (
            <div className="pt-1">
              <Button
                variant="outline"
                size="md"
                disabled={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
              >
                {query.isFetchingNextPage ? 'Loading…' : 'Load more'}
              </Button>
            </div>
          ) : null}
        </div>
      )}

      <p className="text-xs leading-relaxed text-muted">
        Cancelling a confirmed booking up to 2 hours before showtime refunds the full amount to your
        original payment method.
      </p>
    </section>
  );
}
