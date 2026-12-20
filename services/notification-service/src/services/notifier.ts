import type { AuthUser } from '@cinebook/contracts/auth';
import type { InternalShowDetail } from '@cinebook/contracts/catalog';
import type { PoolClient } from '@cinebook/db';
import type { Transporter } from 'nodemailer';
import { uuidv7 } from 'uuidv7';
import {
  formatRupees,
  generateQrPng,
  generateTicketPdf,
  renderTicketEmailHtml,
} from '../ticket/render.js';

interface InternalBookingResponse {
  id: string;
  userId: string;
  showId: string;
  status: string;
  totalPaise: number;
  expiresAt: string;
  showStartsAt: string;
  seats: Array<{ code: string; tier: string; pricePaise: number }>;
}

export interface NotificationService {
  handleBookingConfirmed(
    event: {
      eventId: string;
      payload: {
        bookingId: string;
        showId: string;
        userId: string;
        seats: string[];
        totalPaise: number;
      };
    },
    client: PoolClient,
  ): Promise<void>;
  handleBookingCancelled(
    event: {
      eventId: string;
      payload: {
        bookingId: string;
        showId: string;
        userId: string;
        seats: string[];
        totalPaise: number;
      };
    },
    client: PoolClient,
  ): Promise<void>;
  handlePaymentRefunded(
    event: {
      eventId: string;
      payload: {
        paymentId: string;
        bookingId: string;
        userId: string;
        amountPaise: number;
        refundRef?: string;
      };
    },
    client: PoolClient,
  ): Promise<void>;
}

export function createNotificationService(options: {
  transporter: Transporter;
  mailFrom: string;
  authUrl: string;
  catalogUrl: string;
  bookingUrl: string;
  internalToken: string;
}): NotificationService {
  const { transporter, mailFrom, authUrl, catalogUrl, bookingUrl, internalToken } = options;

  async function fetchInternal<T>(baseUrl: string, path: string): Promise<T> {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
      method: 'GET',
      headers: {
        'x-internal-token': internalToken,
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) {
      throw new Error(`Internal GET ${path} failed (${res.status})`);
    }
    return (await res.json()) as T;
  }

  async function recordSent(
    client: PoolClient,
    eventId: string,
    userId: string,
    type: string,
  ): Promise<void> {
    await client.query(
      `INSERT INTO notifications (id, event_id, user_id, type, status)
       VALUES ($1, $2, $3, $4, 'SENT')
       ON CONFLICT (event_id) DO NOTHING`,
      [uuidv7(), eventId, userId, type],
    );
  }

  return {
    async handleBookingConfirmed(event, client) {
      const { bookingId, showId, userId, seats, totalPaise } = event.payload;
      const [user, booking, show] = await Promise.all([
        fetchInternal<AuthUser>(authUrl, `/internal/users/${userId}`),
        fetchInternal<InternalBookingResponse>(bookingUrl, `/internal/bookings/${bookingId}`),
        fetchInternal<InternalShowDetail>(catalogUrl, `/internal/shows/${showId}`),
      ]);

      const renderInput = {
        bookingId,
        movieTitle: show.movie.title,
        theaterName: show.theater.name,
        screenName: show.screen.name,
        startsAtIso: booking.showStartsAt || show.startsAt,
        seats: seats.length > 0 ? seats : booking.seats.map((s) => s.code),
        totalPaise,
        userName: user.name,
      };

      const qrPng = await generateQrPng(bookingId);
      const pdfBuffer = await generateTicketPdf(renderInput, qrPng);
      const html = renderTicketEmailHtml(renderInput);

      await transporter.sendMail({
        from: mailFrom,
        to: user.email,
        subject: `Your CineBook ticket — ${show.movie.title}`,
        text: `Your CineBook booking for ${show.movie.title} (${renderInput.seats.join(', ')}) at ${show.theater.name} is confirmed. Total paid: ${formatRupees(totalPaise)}. Booking ID: ${bookingId}.`,
        html,
        attachments: [
          {
            filename: 'ticket-qr.png',
            content: qrPng,
            cid: 'ticket-qr',
            contentType: 'image/png',
          },
          {
            filename: `cinebook-ticket-${bookingId.slice(0, 8)}.pdf`,
            content: pdfBuffer,
            contentType: 'application/pdf',
          },
        ],
      });

      await recordSent(client, event.eventId, userId, 'booking.confirmed');
    },

    async handleBookingCancelled(event, client) {
      const { bookingId, showId, userId, seats, totalPaise } = event.payload;
      const [user, show] = await Promise.all([
        fetchInternal<AuthUser>(authUrl, `/internal/users/${userId}`),
        fetchInternal<InternalShowDetail>(catalogUrl, `/internal/shows/${showId}`),
      ]);

      const amount = formatRupees(totalPaise);
      await transporter.sendMail({
        from: mailFrom,
        to: user.email,
        subject: `Booking cancelled — ${show.movie.title}`,
        text: `Your booking ${bookingId} for ${show.movie.title} (${seats.join(', ')}) has been cancelled. A refund of ${amount} has been initiated.`,
        html: `<p>Your booking <strong>${bookingId}</strong> for <strong>${show.movie.title}</strong> (${seats.join(', ')}) has been cancelled.</p><p>A refund of <strong>${amount}</strong> has been initiated and you will receive a confirmation once completed.</p>`,
      });

      await recordSent(client, event.eventId, userId, 'booking.cancelled');
    },

    async handlePaymentRefunded(event, client) {
      const { bookingId, userId, amountPaise, refundRef } = event.payload;
      const user = await fetchInternal<AuthUser>(authUrl, `/internal/users/${userId}`);
      const amount = formatRupees(amountPaise);

      await transporter.sendMail({
        from: mailFrom,
        to: user.email,
        subject: `Refund processed — ${amount}`,
        text: `Your refund of ${amount} for booking ${bookingId} has been processed.${refundRef ? ` Reference: ${refundRef}.` : ''}`,
        html: `<p>Your refund of <strong>${amount}</strong> for booking <strong>${bookingId}</strong> has been processed.</p>${refundRef ? `<p>Refund reference: <code>${refundRef}</code></p>` : ''}`,
      });

      await recordSent(client, event.eventId, userId, 'payment.refunded');
    },
  };
}
