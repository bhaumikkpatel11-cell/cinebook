import { useState } from 'react';
import { BookingDto } from '@cinebook/contracts/booking';
import { ShowDetail } from '@cinebook/contracts/catalog';
import { PaymentDto } from '@cinebook/contracts/payment';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Download } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { z } from 'zod';
import {
  Button,
  Card,
  DotHeading,
  ErrorState,
  HoldTimer,
  Modal,
  PixelCheck,
  Skeleton,
  StatusBadge,
  useToastStore,
} from '@/design/components';
import { DotQR } from '@/design/components/DotQR';
import { apiFetch } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';
import { useAuthStore } from '@/lib/auth/store';
import { formatRupees, formatShowTimeIst } from '@/lib/format';
import { BookingsListPanel } from './BookingsListPanel';
import { buildIcsContent, deriveTicketCode, formatShowDateIst } from './utils';

const PaymentItemSchema = PaymentDto.extend({ currency: z.string() });
const PaymentListResponse = z.object({ items: z.array(PaymentItemSchema) });
type PaymentItem = z.infer<typeof PaymentItemSchema>;
const CANCEL_WINDOW_MS = 2 * 60 * 60 * 1000;

export default function TicketPage() {
  const { id = '' } = useParams();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const accessToken = useAuthStore((s) => s.accessToken);
  const pushToast = useToastStore((s) => s.push);

  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [pollRefund, setPollRefund] = useState(false);

  const bookingQuery = useQuery({
    queryKey: ['booking', id],
    enabled: Boolean(id),
    queryFn: ({ signal }) => apiFetch(`/bookings/${id}`, { schema: BookingDto, signal }),
  });

  const showId = bookingQuery.data?.showId ?? '';
  const showQuery = useQuery({
    queryKey: ['show', showId],
    enabled: Boolean(showId),
    queryFn: ({ signal }) => apiFetch(`/shows/${showId}`, { schema: ShowDetail, signal }),
  });

  const paymentsQuery = useQuery({
    queryKey: ['payments', id],
    enabled: Boolean(id),
    refetchInterval: (query) => {
      if (!pollRefund) return false;
      const items = (query.state.data as { items: PaymentItem[] } | undefined)?.items ?? [];
      if (items.some((p) => p.status === 'REFUNDED')) return false;
      return 1500;
    },
    queryFn: ({ signal }) =>
      apiFetch(`/payments?bookingId=${encodeURIComponent(id)}`, {
        schema: PaymentListResponse,
        signal,
      }),
  });

  const handleDownloadPdf = async () => {
    if (!id) return;
    setDownloadingPdf(true);
    try {
      const headers: Record<string, string> = {};
      if (accessToken) headers.authorization = `Bearer ${accessToken}`;
      const res = await fetch(`/api/tickets/${id}.pdf`, {
        headers,
        credentials: 'include',
      });
      if (!res.ok) {
        throw new Error(`Could not download PDF (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `cinebook-ticket-${id.slice(0, 8)}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'PDF download failed.', 'error');
    } finally {
      setDownloadingPdf(false);
    }
  };

  const handleAddToCalendar = () => {
    const booking = bookingQuery.data;
    const show = showQuery.data;
    if (!booking) return;

    const ics = buildIcsContent({
      bookingId: booking.id,
      movieTitle: show?.movie.title ?? 'CineBook Movie',
      theaterName: show?.theater.name ?? 'Theater',
      cityName: show?.theater.cityName,
      startsAt: booking.showStartsAt,
      runtimeMin: show?.movie.runtimeMin,
      seats: booking.seats.map((s) => s.code),
    });
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cinebook-${deriveTicketCode(booking.id)}.ics`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleConfirmCancel = async () => {
    if (!id) return;
    setCancelling(true);
    try {
      await apiFetch(`/bookings/${id}/cancel`, { method: 'POST' });
      setCancelModalOpen(false);
      setPollRefund(true);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['booking', id] }),
        queryClient.invalidateQueries({ queryKey: ['payments', id] }),
        queryClient.invalidateQueries({ queryKey: ['my-bookings'] }),
      ]);
      // Stop polling refunds automatically after 30 s.
      window.setTimeout(() => setPollRefund(false), 30_000);
      pushToast('Booking cancelled. Refund initiated.', 'success');
    } catch (err) {
      pushToast(err instanceof ApiError ? err.message : 'Could not cancel booking.', 'error');
    } finally {
      setCancelling(false);
    }
  };

  const booking = bookingQuery.data;
  const show = showQuery.data;
  const payments = (paymentsQuery.data as { items: PaymentItem[] } | undefined)?.items ?? [];
  const latestPaid = payments.find(
    (p) => p.status === 'REFUNDED' || p.status === 'REFUND_PENDING' || p.status === 'SUCCEEDED',
  );

  const isPendingPastExpiry =
    booking?.status === 'PENDING' && new Date(booking.expiresAt).getTime() <= Date.now();
  const displayStatus = isPendingPastExpiry ? 'EXPIRED' : booking?.status;
  const canCancel =
    booking?.status === 'CONFIRMED' &&
    new Date(booking.showStartsAt).getTime() - Date.now() > CANCEL_WINDOW_MS;

  const uniqueTiers = Array.from(new Set(booking?.seats.map((s) => s.tier) ?? []));
  const tierLabel = uniqueTiers.join(', ') || 'Standard';
  const totalFormatted = booking ? formatRupees(booking.totalPaise) : '';
  const qrValue = booking ? `cinebook:booking:${booking.id}` : '';
  const ticketCode = booking ? deriveTicketCode(booking.id) : '';

  return (
    <div className="mx-auto grid max-w-[1180px] grid-cols-1 items-start gap-8 px-4 py-8 sm:px-6 lg:grid-cols-[430px_1fr]">
      {/* Left column: Ticket card */}
      <div className="flex flex-col gap-4">
        {bookingQuery.isLoading ? (
          <Skeleton className="h-[580px] w-full rounded-[28px]" />
        ) : bookingQuery.isError || !booking ? (
          <ErrorState
            message={bookingQuery.error?.message ?? 'Could not load ticket.'}
            onRetry={() => void bookingQuery.refetch()}
          />
        ) : booking.status === 'CONFIRMED' ? (
          <Card radius="lg" className="flex flex-col items-center gap-5 p-6 text-center sm:p-8">
            <PixelCheck size={72} />
            <p className="text-xs text-muted">Booking confirmed · {user?.name ?? 'Guest'}</p>

            <div className="flex items-baseline justify-center gap-2.5">
              <span className="font-dot text-5xl font-black leading-none text-text">
                {formatShowTimeIst(booking.showStartsAt).replace(/\s*(AM|PM)$/i, '')}
              </span>
              <span className="text-xs uppercase tracking-wider text-muted">showtime</span>
            </div>

            <div>
              <DotHeading as="h1" className="text-2xl sm:text-3xl">
                {show?.movie.title ?? 'Your Ticket'}
              </DotHeading>
              <p className="mt-1 text-xs text-muted">
                {formatShowDateIst(booking.showStartsAt)} · {show?.theater.name ?? 'Theater'}
                {show?.theater.cityName ? `, ${show.theater.cityName}` : ''}
              </p>
            </div>

            {/* Inner stub with Screen / Seats / Tier + DotQR */}
            <div className="flex w-full flex-col items-center gap-5 rounded-[20px] border border-line bg-bg/50 p-5">
              <div className="grid w-full grid-cols-3 gap-2 text-center">
                <div>
                  <div className="text-[11px] text-muted">Screen</div>
                  <div className="mt-0.5 text-sm font-bold text-text">
                    {show?.screen.name ?? 'Audi'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted">Seats</div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-text">
                    {booking.seats.map((s) => s.code).join(', ')}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted">Tier</div>
                  <div className="mt-0.5 text-sm font-bold text-text">{tierLabel}</div>
                </div>
              </div>

              <DotQR value={qrValue} size={186} />

              <p className="font-mono text-[11px] text-muted">
                <span className="text-text">{ticketCode}</span> · scan at the entrance
              </p>
            </div>

            {/* Actions */}
            <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2">
              <Button
                variant="primary"
                size="md"
                disabled={downloadingPdf}
                data-pdf-url={`/api/tickets/${booking.id}.pdf`}
                onClick={() => void handleDownloadPdf()}
                className="w-full whitespace-nowrap"
              >
                <Download className="h-4 w-4 shrink-0" aria-hidden />
                {downloadingPdf ? 'Downloading…' : 'Download PDF'}
              </Button>
              <Button
                variant="outline"
                size="md"
                onClick={handleAddToCalendar}
                className="w-full whitespace-nowrap"
              >
                <CalendarPlus className="h-4 w-4 shrink-0" aria-hidden />
                Add to calendar
              </Button>
            </div>

            <div className="w-full border-t border-line pt-4">
              {canCancel ? (
                <Button
                  variant="outline"
                  size="md"
                  onClick={() => setCancelModalOpen(true)}
                  className="w-full text-red hover:border-red/60"
                >
                  Cancel booking
                </Button>
              ) : (
                <p className="text-xs text-muted">Cancellation closes 2 hours before the show.</p>
              )}
            </div>
          </Card>
        ) : booking.status === 'CANCELLED' ? (
          <Card radius="lg" className="flex flex-col items-start gap-4 p-7">
            <StatusBadge status="CANCELLED" />
            <DotHeading as="h1" className="text-2xl">
              {show?.movie.title ?? 'Booking cancelled'}
            </DotHeading>
            <p className="text-sm text-muted">
              {formatShowDateIst(booking.showStartsAt)} · {formatShowTimeIst(booking.showStartsAt)}{' '}
              · {show?.theater.name ?? 'Theater'}
            </p>
            <p className="font-mono text-xs text-text">
              Seats: {booking.seats.map((s) => s.code).join(', ')}
            </p>
            {latestPaid ? (
              <p className="rounded-[12px] border border-green/40 bg-green/10 px-3.5 py-2.5 text-xs font-medium text-green">
                {latestPaid.status === 'REFUNDED'
                  ? `Refund of ${totalFormatted} processed`
                  : 'Refund in progress'}
              </p>
            ) : (
              <p className="text-xs text-muted">Not charged.</p>
            )}
            <Link to={`/shows/${booking.showId}/seats`}>
              <Button variant="outline" size="md">
                Book again
              </Button>
            </Link>
          </Card>
        ) : displayStatus === 'PENDING' ? (
          <Card radius="lg" className="flex flex-col gap-5 p-7">
            <div className="flex items-center justify-between gap-2">
              <StatusBadge status="PENDING" />
            </div>
            <DotHeading as="h1" className="text-2xl">
              Payment not finished
            </DotHeading>
            <HoldTimer expiresAt={booking.expiresAt} />
            <p className="text-xs text-muted">
              {show?.movie.title ?? 'Show'} · Seats {booking.seats.map((s) => s.code).join(', ')} ·{' '}
              {totalFormatted}
            </p>
            <Link to={`/checkout/${booking.id}`} className="w-full">
              <Button variant="accent" size="lg" className="w-full">
                Complete payment
              </Button>
            </Link>
          </Card>
        ) : (
          <Card radius="lg" className="flex flex-col items-start gap-4 p-7">
            <StatusBadge status={displayStatus ?? booking.status} />
            <DotHeading as="h1" className="text-2xl">
              {displayStatus === 'EXPIRED' ? 'Hold expired' : 'Payment failed'}
            </DotHeading>
            <p className="text-sm text-muted">
              {displayStatus === 'EXPIRED'
                ? 'Your 5-minute hold ended before payment completed, so those seats went back on sale.'
                : 'Your payment did not go through and the selected seats were released.'}
            </p>
            {latestPaid && displayStatus === 'EXPIRED' ? (
              <p className="rounded-[12px] border border-green/40 bg-green/10 px-3.5 py-2.5 text-xs font-medium text-green">
                {latestPaid.status === 'REFUNDED'
                  ? `Refund of ${totalFormatted} processed`
                  : 'Refund in progress'}
              </p>
            ) : null}
            <Link to={`/shows/${booking.showId}/seats`}>
              <Button variant="primary" size="md">
                Book again
              </Button>
            </Link>
          </Card>
        )}
      </div>

      {/* Right column: My bookings list */}
      <BookingsListPanel activeBookingId={booking?.id} headingLevel="h2" />

      {/* Cancel confirmation Modal */}
      <Modal
        open={cancelModalOpen}
        title="Cancel booking?"
        maxWidthClass="max-w-md"
        onClose={() => setCancelModalOpen(false)}
      >
        <div className="flex flex-col gap-5">
          <p className="text-sm text-muted">
            Cancel booking? <strong className="text-text">{totalFormatted}</strong> will be refunded
            to your original payment method.
          </p>
          <div className="flex justify-end gap-3">
            <Button variant="outline" size="md" onClick={() => setCancelModalOpen(false)}>
              Keep booking
            </Button>
            <Button
              variant="primary"
              size="md"
              disabled={cancelling}
              onClick={() => void handleConfirmCancel()}
              className="bg-red text-[#0b0c0e] hover:brightness-95"
            >
              {cancelling ? 'Cancelling…' : 'Confirm cancel'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
