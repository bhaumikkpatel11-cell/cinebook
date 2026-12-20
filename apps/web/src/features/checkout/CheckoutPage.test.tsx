import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastViewport, useToastStore } from '@/design/components';
import { createQueryClient } from '@/lib/api/queryClient';
import { useAuthStore } from '@/lib/auth/store';
import { useHoldStore } from '@/lib/hold/store';
import CheckoutPage from './CheckoutPage';

const BOOKING_ID = '01960d8a-7f5b-7000-8000-000000000101';
const SHOW_ID = '01960d8a-7f5b-7000-8000-000000000102';
const PAYMENT_ID = '01960d8a-7f5b-7000-8000-000000000103';

const showFixture = {
  id: SHOW_ID,
  startsAt: '2026-12-25T13:00:00.000Z',
  endsAt: '2026-12-25T15:30:00.000Z',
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
};

let bookingStatus: 'PENDING' | 'CONFIRMED' | 'FAILED' | 'EXPIRED' | 'CANCELLED' = 'PENDING';
let paymentStatus: 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'REFUND_PENDING' | 'REFUNDED' =
  'PROCESSING';
let postMode: 'ok' | 'neterr-then-ok' | 'exists' = 'ok';
let netErrOnce = true;
const capturedKeys: string[] = [];

function makeBooking(status = bookingStatus) {
  return {
    id: BOOKING_ID,
    showId: SHOW_ID,
    status,
    seats: [
      { code: 'F7', tier: 'PRIME', pricePaise: 32000 },
      { code: 'F8', tier: 'PRIME', pricePaise: 32000 },
    ],
    totalPaise: 64000,
    expiresAt: new Date(Date.now() + 200_000).toISOString(),
    showStartsAt: showFixture.startsAt,
    createdAt: new Date().toISOString(),
  };
}

function makePayment(status = paymentStatus) {
  return {
    id: PAYMENT_ID,
    bookingId: BOOKING_ID,
    userId: '01960d8a-7f5b-7000-8000-000000000009',
    amountPaise: 64000,
    currency: 'INR',
    status,
    scenario: 'ok',
    providerRef: 'pi_test',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

const server = setupServer(
  http.get(`/api/bookings/${BOOKING_ID}`, () => HttpResponse.json(makeBooking())),
  http.get(`/api/shows/${SHOW_ID}`, () => HttpResponse.json(showFixture)),
  http.get('/api/payments', () => HttpResponse.json({ items: [] })),
  http.get(`/api/payments/${PAYMENT_ID}`, () => HttpResponse.json(makePayment())),
  http.post('/api/payments', ({ request }) => {
    const key = request.headers.get('idempotency-key') ?? '';
    capturedKeys.push(key);
    if (postMode === 'neterr-then-ok' && netErrOnce) {
      netErrOnce = false;
      return HttpResponse.error();
    }
    if (postMode === 'exists') {
      return HttpResponse.json(
        {
          error: {
            code: 'PAYMENT_EXISTS',
            message: 'Payment already exists',
            requestId: 'req-1',
            details: { paymentId: PAYMENT_ID },
          },
        },
        { status: 409 },
      );
    }
    return HttpResponse.json({ payment: makePayment('PROCESSING') }, { status: 201 });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.useRealTimers();
  bookingStatus = 'PENDING';
  paymentStatus = 'PROCESSING';
  postMode = 'ok';
  netErrOnce = true;
  capturedKeys.length = 0;
  useToastStore.setState({ items: [] });
});
afterAll(() => server.close());

beforeEach(() => {
  useAuthStore.setState({
    status: 'authenticated',
    user: {
      id: '01960d8a-7f5b-7000-8000-000000000009',
      email: 'demo@cinebook.dev',
      name: 'Demo User',
      role: 'USER',
    },
    accessToken: 'tok-test',
  });
});

function renderCheckout() {
  const qc = createQueryClient();
  const router = createMemoryRouter(
    [
      { path: '/checkout/:bookingId', element: <CheckoutPage /> },
      { path: '/bookings/:id', element: <div data-testid="ticket-route">TICKET PAGE</div> },
      { path: '/bookings', element: <div data-testid="my-bookings-route">MY BOOKINGS</div> },
      { path: '/shows/:showId/seats', element: <div data-testid="seats-route">SEATS PAGE</div> },
    ],
    { initialEntries: [`/checkout/${BOOKING_ID}`] },
  );
  const rendered = render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
      <ToastViewport />
    </QueryClientProvider>,
  );
  return { ...rendered, router };
}

describe('CheckoutPage', () => {
  it('1. renders booking, tiers, total, timer, and arrow keys move the scenario radio group', async () => {
    renderCheckout();
    expect(await screen.findByText('CHECKOUT')).toBeInTheDocument();
    expect(screen.getByText(/F7, F8 · PRIME × 2/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Pay ₹640/i })).toBeInTheDocument();

    const radios = screen.getAllByRole('radio');
    expect(radios[0]).toHaveAttribute('aria-checked', 'true');
    radios[0]!.focus();
    fireEvent.keyDown(radios[0]!, { key: 'ArrowDown' });
    expect(radios[1]).toHaveAttribute('aria-checked', 'true');
    expect(document.activeElement).toBe(radios[1]);
  });

  it('2. pay ok shows processing list and navigates to /bookings/:id once CONFIRMED', async () => {
    const user = userEvent.setup();
    renderCheckout();
    await screen.findByText('CHECKOUT');

    await user.click(screen.getByRole('button', { name: /Pay ₹640/i }));
    expect(await screen.findByText('PROCESSING PAYMENT')).toBeInTheDocument();

    bookingStatus = 'CONFIRMED';
    paymentStatus = 'SUCCEEDED';
    await waitFor(() => expect(screen.getByTestId('ticket-route')).toBeInTheDocument(), {
      timeout: 5000,
    });
  });

  it('3. pay fail displays PAYMENT DECLINED and Pick seats again link', async () => {
    const user = userEvent.setup();
    renderCheckout();
    await screen.findByText('CHECKOUT');

    await user.click(screen.getByRole('radio', { name: /Card declined/i }));
    await user.click(screen.getByRole('button', { name: /Pay ₹640/i }));
    await screen.findByText('PROCESSING PAYMENT');

    bookingStatus = 'FAILED';
    paymentStatus = 'FAILED';
    expect(await screen.findByText('PAYMENT DECLINED', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Pick seats again/i })).toBeInTheDocument();
  });

  it('4. network error then retry sends the exact same Idempotency-Key twice', async () => {
    postMode = 'neterr-then-ok';
    const user = userEvent.setup();
    renderCheckout();
    await screen.findByText('CHECKOUT');

    await user.click(screen.getByRole('button', { name: /Pay ₹640/i }));
    expect(await screen.findByText(/Network error/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Pay ₹640/i }));
    expect(await screen.findByText('PROCESSING PAYMENT')).toBeInTheDocument();

    expect(capturedKeys).toHaveLength(2);
    expect(capturedKeys[0]).toBeTruthy();
    expect(capturedKeys[1]).toBe(capturedKeys[0]);
  });

  it('5. 409 PAYMENT_EXISTS resumes polling the existing payment', async () => {
    postMode = 'exists';
    const user = userEvent.setup();
    renderCheckout();
    await screen.findByText('CHECKOUT');

    await user.click(screen.getByRole('button', { name: /Pay ₹640/i }));
    expect(await screen.findByText('PROCESSING PAYMENT')).toBeInTheDocument();

    bookingStatus = 'CONFIRMED';
    paymentStatus = 'SUCCEEDED';
    await waitFor(() => expect(screen.getByTestId('ticket-route')).toBeInTheDocument(), {
      timeout: 5000,
    });
  });

  it('6. late outcome (EXPIRED + REFUND_PENDING) shows automatic refund message', async () => {
    const user = userEvent.setup();
    renderCheckout();
    await screen.findByText('CHECKOUT');

    await user.click(screen.getByRole('button', { name: /Pay ₹640/i }));
    await screen.findByText('PROCESSING PAYMENT');

    bookingStatus = 'EXPIRED';
    paymentStatus = 'REFUND_PENDING';
    expect(
      await screen.findByText(/We're refunding ₹640 automatically/i, {}, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it('7. stops polling and shows still waiting message after 45s without a final state', async () => {
    renderCheckout();
    expect(await screen.findByText('CHECKOUT')).toBeInTheDocument();

    vi.useFakeTimers();
    const payBtn = screen.getByRole('button', { name: /Pay ₹640/i });
    await act(async () => {
      fireEvent.click(payBtn);
      await Promise.resolve();
    });
    expect(screen.getByText('PROCESSING PAYMENT')).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(48_000);
    });
    expect(
      screen.getByText(/Still waiting for the bank\. We'll email you when it's confirmed\./i),
    ).toBeInTheDocument();
  });

  it('8. redirects non-PENDING booking straight to /bookings/:id', async () => {
    bookingStatus = 'CONFIRMED';
    renderCheckout();
    expect(await screen.findByTestId('ticket-route')).toBeInTheDocument();
  });

  it('16. lost scenario shows Recovering via reconciliation after 30s and keeps polling until 120s', async () => {
    renderCheckout();
    expect(await screen.findByText('CHECKOUT')).toBeInTheDocument();

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('radio', { name: /Lost confirmation/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Pay ₹640/i }));
      await Promise.resolve();
    });
    expect(screen.getByText('PROCESSING PAYMENT')).toBeInTheDocument();
    expect(screen.queryByText('Recovering via reconciliation…')).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    expect(screen.getByText('Recovering via reconciliation…')).toBeInTheDocument();

    // Still polling well past 45s default timeout.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(screen.getByText('PROCESSING PAYMENT')).toBeInTheDocument();
    expect(screen.queryByText(/STILL WAITING FOR THE BANK/i)).not.toBeInTheDocument();

    // Stops at 120s.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(62_000);
    });
    expect(screen.getByText('STILL WAITING FOR THE BANK')).toBeInTheDocument();
  });

  it('17. clears stored active hold when checkout ends declined', async () => {
    useHoldStore.getState().setHold({
      bookingId: BOOKING_ID,
      showId: SHOW_ID,
      seats: [{ code: 'F7', tier: 'PRIME', pricePaise: 32000 }],
      totalPaise: 32000,
      expiresAt: new Date(Date.now() + 200_000).toISOString(),
      serverNow: new Date().toISOString(),
    });
    expect(useHoldStore.getState().byShow[SHOW_ID]).toBeDefined();

    const user = userEvent.setup();
    renderCheckout();
    await screen.findByText('CHECKOUT');

    await user.click(screen.getByRole('radio', { name: /Card declined/i }));
    await user.click(screen.getByRole('button', { name: /Pay ₹640/i }));
    await screen.findByText('PROCESSING PAYMENT');

    bookingStatus = 'FAILED';
    paymentStatus = 'FAILED';
    expect(await screen.findByText('PAYMENT DECLINED', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(useHoldStore.getState().byShow[SHOW_ID]).toBeUndefined();
  });
});
