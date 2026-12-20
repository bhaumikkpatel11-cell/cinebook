import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card, DotHeading, Skeleton } from '@/design/components';
import { SeatMap } from '@/features/seats/SeatMap';
import { apiFetch } from '@/lib/api/client';
import { formatRupees } from '@/lib/format';
import { AdminTheatersListSchema } from './types';

const EMPTY_SET: ReadonlySet<string> = new Set();

export function TheatersSection() {
  const theatersQuery = useQuery({
    queryKey: ['admin', 'theaters'],
    queryFn: ({ signal }) =>
      apiFetch('/admin/theaters', { schema: AdminTheatersListSchema, signal }),
  });

  const theaters = theatersQuery.data?.items ?? [];
  const [selectedScreenId, setSelectedScreenId] = useState<string>('');

  const selectedEntry = useMemo(() => {
    for (const t of theaters) {
      for (const sc of t.screens) {
        if (sc.id === selectedScreenId) return { theater: t, screen: sc };
      }
    }
    const firstT = theaters[0];
    const firstS = firstT?.screens[0];
    return firstT && firstS ? { theater: firstT, screen: firstS } : null;
  }, [theaters, selectedScreenId]);

  const previewTiers = useMemo(() => {
    if (!selectedEntry) return [];
    return selectedEntry.screen.layout.tiers.map((tier) => ({
      name: tier.name,
      rows: tier.rows,
      pricePaise: tier.price,
    }));
  }, [selectedEntry]);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <DotHeading as="h1" className="text-3xl sm:text-4xl">
          THEATERS & SCREENS
        </DotHeading>
        <p className="mt-1 text-xs text-muted">
          Read-only catalog overview — select any screen to preview its seat map layout
        </p>
      </div>

      {theatersQuery.isLoading ? (
        <Skeleton className="h-[320px] w-full rounded-[24px]" />
      ) : (
        <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[320px_minmax(0,1fr)]">
          <Card radius="md" className="flex flex-col gap-4 p-4">
            {theaters.map((theater) => (
              <div key={theater.id} className="flex flex-col gap-1.5">
                <div>
                  <div className="text-sm font-semibold text-text">{theater.name}</div>
                  <div className="text-xs text-muted">{theater.cityName}</div>
                </div>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {theater.screens.map((sc) => {
                    const active = selectedEntry?.screen.id === sc.id;
                    return (
                      <button
                        key={sc.id}
                        type="button"
                        onClick={() => setSelectedScreenId(sc.id)}
                        className={[
                          'min-h-11 cursor-pointer rounded-full border px-3.5 text-xs font-medium transition',
                          active
                            ? 'border-transparent bg-btn text-btn-ink'
                            : 'border-line bg-bg text-muted hover:text-text',
                        ].join(' ')}
                      >
                        {sc.name} · {sc.capacity}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </Card>

          {selectedEntry ? (
            <div className="flex min-w-0 flex-col gap-4">
              <Card radius="md" className="flex flex-wrap items-center justify-between gap-4 p-4">
                <div>
                  <div className="text-sm font-semibold text-text">
                    {selectedEntry.theater.name} · {selectedEntry.screen.name}
                  </div>
                  <div className="text-xs text-muted">
                    Capacity {selectedEntry.screen.capacity} seats · Read-only preview
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {previewTiers.map((t) => (
                    <span
                      key={t.name}
                      className="rounded-full border border-line-strong px-3 py-1 font-mono text-[11px] text-text"
                    >
                      {t.name} · {formatRupees(t.pricePaise)}
                    </span>
                  ))}
                </div>
              </Card>

              <div className="pointer-events-none select-none">
                <SeatMap
                  layout={selectedEntry.screen.layout}
                  tiers={previewTiers}
                  bookedSet={EMPTY_SET}
                  heldSet={EMPTY_SET}
                  selectedSet={EMPTY_SET}
                  onToggleSeat={() => undefined}
                />
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
