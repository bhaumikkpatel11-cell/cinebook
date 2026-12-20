import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ToastViewport } from '@/design/components';
import { createQueryClient } from '@/lib/api/queryClient';
import { useAuthStore } from '@/lib/auth/store';
import TicketPage from './TicketPage';
import { buildIcsContent, deriveTicketCode } from './utils';

const BOOKING_ID = '01960d8a-7f5b-7000-8000-00000000abcd';
const SHOW_ID = '01960d8a-7f5b-7000-8000-000000000050';
const PAYMENT_ID = '01960d8a-7f5b-7000-8000-000000000099';

let showStartsAt = new Date(Date.now() + 6 * 3600_000).toISOString();
let bookingStatus: 'CONFIRMED' | 'CANCELLED' = 'CONFIRMED';
let paymentStatus: 'SUCCEEDED' | 'REFUND_PENDING' | 'REFUNDED' = 'SUCCEEDED';
let cancelCalled = false;

const server = setupServer(
  http.get(`/api/bookings/${BOOKING_ID}`, () =>
    HttpResponse.json({
      id: BOOKING_ID,
      showId: SHOW_ID,
      status: bookingStatus,
      seats: [
        { code: 'F7', tier: 'PRIME', pricePaise: 32000 },
        { code: 'F8', tier: 'PRIME', pricePaise: 32000 },
      ],
      totalPaise: 64000,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      showStartsAt,
      createdAt: new Date().toISOString(),
    }),
  ),
  http.get(`/api/shows/${SHOW_ID}`, () =>
    HttpResponse.json({
      id: SHOW_ID,
      startsAt: showStartsAt,
      endsAt: new Date(new Date(showStartsAt).getTime() + 140 * 60_000).toISOString(),
      format: '2D',
      language: 'Hindi',
      version: 1,
      movie: {
        id: '01960d8a-7f5b-7000-8000-000000000001',
        title: 'Monsoon Protocol',
        runtimeMin: 140,
        certification: 'UA',
        posterUrl: null,
      },
      theater: {
        id: '01960d8a-7f5b-7000-8000-000000000020',
        name: 'Orion Luxe Cinemas',
        address: 'Rajajinagar',
        citySlug: 'bengaluru',
        cityName: 'Bengaluru',
      },
      screen: {
        id: '01960d8a-7f5b-7000-8000-000000000030',
        name: 'Audi 4',
        capacity: 20,
        layout: {
          rows: ['F'],
          seatsPerRow: 10,
          aisleAfter: [5],
          tiers: [{ name: 'PRIME', rows: ['F'], price: 32000 }],
          blocked: [],
        },
      },
      tiers: [{ name: 'PRIME', rows: ['F'], pricePaise: 32000 }],
    }),
  ),
  http.get('/api/payments', () =>
    HttpResponse.json({
      items: [
        {
          id: PAYMENT_ID,
          bookingId: BOOKING_ID,
          userId: '01960d8a-7f5b-7000-8000-000000000009',
          amountPaise: 64000,
          currency: 'INR',
          status: paymentStatus,
          scenario: 'ok',
          providerRef: 'pi_test',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    }),
  ),
  http.get('/api/me/bookings', () => HttpResponse.json({ items: [], nextCursor: null })),
  http.post(`/api/bookings/${BOOKING_ID}/cancel`, () => {
    cancelCalled = true;
    bookingStatus = 'CANCELLED';
    paymentStatus = 'REFUNDED';
    return HttpResponse.json({ outcome: 'CANCELLED' });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  showStartsAt = new Date(Date.now() + 6 * 3600_000).toISOString();
  bookingStatus = 'CONFIRMED';
  paymentStatus = 'SUCCEEDED';
  cancelCalled = false;
});
afterAll(() => server.close());

beforeEach(() => {
  useAuthStore.setState({
    status: 'authenticated',
    user: {
      id: '01960d8a-7f5b-7000-8000-000000000009',
      email: 'demo@cinebook.dev',
      name: 'Aarav Kumar',
      role: 'USER',
    },
    accessToken: 'tok-test',
  });
});

function renderTicket() {
  const qc = createQueryClient();
  const router = createMemoryRouter([{ path: '/bookings/:id', element: <TicketPage /> }], {
    initialEntries: [`/bookings/${BOOKING_ID}`],
  });
  return render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
      <ToastViewport />
    </QueryClientProvider>,
  );
}

describe('TicketPage', () => {
  it('9. CONFIRMED renders QR encoding, ticket code, PDF link target, and valid .ics DTSTART/DTEND', async () => {
    renderTicket();
    expect(
      await screen.findByRole('img', { name: `QR code for cinebook:booking:${BOOKING_ID}` }),
    ).toBeInTheDocument();
    expect(screen.getByText(deriveTicketCode(BOOKING_ID))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Download PDF/i })).toHaveAttribute(
      'data-pdf-url',
      `/api/tickets/${BOOKING_ID}.pdf`,
    );

    const ics = buildIcsContent({
      bookingId: BOOKING_ID,
      movieTitle: 'Monsoon Protocol',
      theaterName: 'Orion Luxe Cinemas',
      cityName: 'Bengaluru',
      startsAt: '2026-12-25T13:00:00.000Z',
      runtimeMin: 140,
      seats: ['F7', 'F8'],
    });
    expect(ics).toContain('DTSTART:20261225T130000Z');
    expect(ics).toContain('DTEND:20261225T152000Z');
  });

  it('10. cancel flow opens modal, calls cancel endpoint, switches to CANCELLED and shows refund', async () => {
    const user = userEvent.setup();
    renderTicket();

    await user.click(await screen.findByRole('button', { name: /Cancel booking/i }));
    expect(
      await screen.findByText(/will be refunded to your original payment method/i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Confirm cancel/i }));
    await waitFor(() => expect(cancelCalled).toBe(true));
    expect(await screen.findByText('Refund of ₹640 processed')).toBeInTheDocument();
  });

  it('11. inside 2-hour window hides cancel button and shows explanation', async () => {
    showStartsAt = new Date(Date.now() + 60 * 60_000).toISOString();
    renderTicket();

    expect(
      await screen.findByText(/Cancellation closes 2 hours before the show\./i),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Cancel booking/i })).toBeNull();
  });
});
