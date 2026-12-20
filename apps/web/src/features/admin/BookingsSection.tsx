import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Card, DotHeading, Modal, StatusBadge } from '@/design/components';
import { apiFetch } from '@/lib/api/client';
import { formatRupees, formatShowTimeIst } from '@/lib/format';
import { AdminBookingsListSchema, type AdminBookingRow } from './types';

export function BookingsSection() {
  const [status, setStatus] = useState('');
  const [showId, setShowId] = useState('');
  const [prefix, setPrefix] = useState('');
  const [selected, setSelected] = useState<AdminBookingRow | null>(null);

  const query = useQuery({
    queryKey: ['admin', 'bookings', status, showId, prefix],
    queryFn: ({ signal }) => {
      const qs = new URLSearchParams({ limit: '50' });
      if (status) qs.set('status', status);
      if (showId.trim()) qs.set('showId', showId.trim());
      if (prefix.trim()) qs.set('q', prefix.trim());
      return apiFetch(`/admin/bookings?${qs.toString()}`, {
        schema: AdminBookingsListSchema,
        signal,
      });
    },
  });

  return (
    <div className="flex flex-col gap-6">
      <div>
        <DotHeading as="h1" className="text-3xl sm:text-4xl">
          BOOKINGS
        </DotHeading>
        <p className="mt-1 text-xs text-muted">
          Inspect recent booking states without exposing user email addresses
        </p>
      </div>

      <Card radius="md" className="flex flex-wrap items-end gap-4 p-4">
        <label className="flex flex-col gap-1 text-xs text-muted">
          Status
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="min-h-11 rounded-[12px] border border-line-strong bg-bg px-3 text-sm text-text"
          >
            <option value="">All statuses</option>
            <option value="PENDING">PENDING</option>
            <option value="CONFIRMED">CONFIRMED</option>
            <option value="FAILED">FAILED</option>
            <option value="EXPIRED">EXPIRED</option>
            <option value="CANCELLED">CANCELLED</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-xs text-muted">
          Booking ID prefix
          <input
            type="text"
            placeholder="0196…"
            value={prefix}
            onChange={(e) => setPrefix(e.target.value)}
            className="min-h-11 rounded-[12px] border border-line-strong bg-bg px-3 font-mono text-sm text-text"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs text-muted">
          Show ID (UUID)
          <input
            type="text"
            placeholder="Optional show UUID"
            value={showId}
            onChange={(e) => setShowId(e.target.value)}
            className="min-h-11 rounded-[12px] border border-line-strong bg-bg px-3 font-mono text-sm text-text"
          />
        </label>
      </Card>

      <Card radius="md" className="min-w-0 p-5">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-line text-muted">
                <th className="pb-2.5 pr-4 font-medium">Booking</th>
                <th className="pb-2.5 pr-4 font-medium">Status</th>
                <th className="pb-2.5 pr-4 font-medium">Seats</th>
                <th className="pb-2.5 pr-4 font-medium">Amount</th>
                <th className="pb-2.5 pr-4 font-medium">Created</th>
                <th className="pb-2.5 text-right font-medium">Details</th>
              </tr>
            </thead>
            <tbody>
              {(query.data?.items ?? []).length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-muted">
                    {query.isLoading ? 'Loading bookings…' : 'No bookings match your filters.'}
                  </td>
                </tr>
              ) : (
                query.data!.items.map((row) => (
                  <tr key={row.id} className="border-b border-line/60 last:border-b-0">
                    <td className="py-3 pr-4 font-mono text-text">{row.id.slice(0, 13)}…</td>
                    <td className="py-3 pr-4">
                      <StatusBadge status={row.status} />
                    </td>
                    <td className="py-3 pr-4 font-mono text-muted">{row.seats.join(', ')}</td>
                    <td className="py-3 pr-4 font-mono font-semibold text-text">
                      {formatRupees(row.totalPaise)}
                    </td>
                    <td className="py-3 pr-4 text-muted">{formatShowTimeIst(row.createdAt)}</td>
                    <td className="py-3 text-right">
                      <Button variant="outline" size="md" onClick={() => setSelected(row)}>
                        View
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <Modal
        open={Boolean(selected)}
        title="Booking details"
        maxWidthClass="max-w-md"
        onClose={() => setSelected(null)}
      >
        {selected ? (
          <div className="flex flex-col gap-3 font-mono text-xs">
            <div className="flex items-center justify-between">
              <span className="text-muted">Status</span>
              <StatusBadge status={selected.status} />
            </div>
            <div>
              <div className="text-muted">Booking ID</div>
              <div className="mt-0.5 break-all text-text">{selected.id}</div>
            </div>
            <div>
              <div className="text-muted">Show ID</div>
              <div className="mt-0.5 break-all text-text">{selected.showId}</div>
            </div>
            <div>
              <div className="text-muted">Seats</div>
              <div className="mt-0.5 text-text">{selected.seats.join(', ')}</div>
            </div>
            <div>
              <div className="text-muted">Amount</div>
              <div className="mt-0.5 text-text">{formatRupees(selected.totalPaise)}</div>
            </div>
            <div>
              <div className="text-muted">Payment ID</div>
              <div className="mt-0.5 break-all text-text">{selected.paymentId ?? 'None'}</div>
            </div>
            <div>
              <div className="text-muted">Close reason</div>
              <div className="mt-0.5 text-text">{selected.closeReason ?? '—'}</div>
            </div>
            <div className="border-t border-line pt-3 text-muted">
              <div>created: {new Date(selected.createdAt).toLocaleString()}</div>
              <div>updated: {new Date(selected.updatedAt).toLocaleString()}</div>
              <div>expires: {new Date(selected.expiresAt).toLocaleString()}</div>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
