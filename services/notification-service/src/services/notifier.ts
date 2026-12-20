import type { AuthUser } from '@cinebook/contracts/auth';
import type { InternalShowDetail } from '@cinebook/contracts/catalog';
import type { PoolClient } from '@cinebook/db';
import { httpClient } from '@cinebook/http';
import type { Transporter } from 'nodemailer';
import { uuidv7 } from 'uuidv7';
import {
  formatRupees,
  generateQrPng,
  generateTicketPdf,
  renderTicketEmailHtml,
} from '../ticket/render.js';

export interface InternalBookingResponse {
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
  webUrl?: string;
}): NotificationService {
  const {
    transporter,
    mailFrom,
    authUrl,
    catalogUrl,
    bookingUrl,
    internalToken,
    webUrl = process.env.WEB_URL ?? 'http://localhost:3000',
  } = options;
  const webBase = webUrl.replace(/\/+$/, '');

  const authClient = httpClient({
    baseUrl: authUrl,
    internalToken,
    timeoutMs: 3000,
    maxRetries: 2,
  });
  const catalogClient = httpClient({
    baseUrl: catalogUrl,
    internalToken,
    timeoutMs: 3000,
    maxRetries: 2,
  });
  // Supports comma-separated BOOKING_URL for seamless replica failover.
  const bookingClient = httpClient({
    baseUrl: bookingUrl,
    internalToken,
    timeoutMs: 3000,
    maxRetries: 2,
  });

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
        authClient.get<AuthUser>(`/internal/users/${userId}`),
        bookingClient.get<InternalBookingResponse>(`/internal/bookings/${bookingId}`),
        catalogClient.get<InternalShowDetail>(`/internal/shows/${showId}`),
      ]);

      const ticketUrl = `${webBase}/bookings/${bookingId}`;
      const renderInput = {
        bookingId,
        movieTitle: show.movie.title,
        theaterName: show.theater.name,
        screenName: show.screen.name,
        startsAtIso: booking.showStartsAt || show.startsAt,
        seats: seats.length > 0 ? seats : booking.seats.map((s) => s.code),
        totalPaise,
        userName: user.name,
        ticketUrl,
      };

      const qrPng = await generateQrPng(`cinebook:booking:${bookingId}`);
      const pdfBuffer = await generateTicketPdf(renderInput, qrPng);
      const html = renderTicketEmailHtml(renderInput);

      await transporter.sendMail({
        from: mailFrom,
        to: user.email,
        subject: `Your CineBook ticket — ${show.movie.title}`,
        text: `Your CineBook booking for ${show.movie.title} (${renderInput.seats.join(', ')}) at ${show.theater.name} is confirmed. Total paid: ${formatRupees(totalPaise)}. View your ticket: ${ticketUrl}`,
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
        authClient.get<AuthUser>(`/internal/users/${userId}`),
        catalogClient.get<InternalShowDetail>(`/internal/shows/${showId}`),
      ]);

      const ticketUrl = `${webBase}/bookings/${bookingId}`;
      const amount = formatRupees(totalPaise);
      await transporter.sendMail({
        from: mailFrom,
        to: user.email,
        subject: `Booking cancelled — ${show.movie.title}`,
        text: `Your booking ${bookingId} for ${show.movie.title} (${seats.join(', ')}) has been cancelled. A refund of ${amount} has been initiated. View your ticket: ${ticketUrl}`,
        html: `<p>Your booking <strong>${bookingId}</strong> for <strong>${show.movie.title}</strong> (${seats.join(', ')}) has been cancelled.</p><p>A refund of <strong>${amount}</strong> has been initiated and you will receive a confirmation once completed.</p><p><a href="${ticketUrl}">View your ticket</a></p>`,
      });

      await recordSent(client, event.eventId, userId, 'booking.cancelled');
    },

    async handlePaymentRefunded(event, client) {
      const { bookingId, userId, amountPaise, refundRef } = event.payload;
      const user = await authClient.get<AuthUser>(`/internal/users/${userId}`);
      const ticketUrl = `${webBase}/bookings/${bookingId}`;
      const amount = formatRupees(amountPaise);

      await transporter.sendMail({
        from: mailFrom,
        to: user.email,
        subject: `Refund processed — ${amount}`,
        text: `Your refund of ${amount} for booking ${bookingId} has been processed.${refundRef ? ` Reference: ${refundRef}.` : ''} View your ticket: ${ticketUrl}`,
        html: `<p>Your refund of <strong>${amount}</strong> for booking <strong>${bookingId}</strong> has been processed.</p>${refundRef ? `<p>Refund reference: <code>${refundRef}</code></p>` : ''}<p><a href="${ticketUrl}">View your ticket</a></p>`,
      });

      await recordSent(client, event.eventId, userId, 'payment.refunded');
    },
  };
}
