import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastViewport, useToastStore } from '@/design/components';
import { createQueryClient } from '@/lib/api/queryClient';
import { useAuthStore } from '@/lib/auth/store';
import { useSeatSelectionStore } from '@/lib/hold/selection';
import { useHoldStore } from '@/lib/hold/store';
import SeatSelectionPage from './SeatSelectionPage';

type Handler = (...args: unknown[]) => void;
const fakeSocketState = vi.hoisted(() => {
  const listeners = new Map<string, Set<Handler>>();
  const emitted: Array<{ event: string; payload: unknown }> = [];
  const socket = {
    connected: false,
    on(event: string, fn: Handler) {
      const set = listeners.get(event) ?? new Set<Handler>();
      set.add(fn);
      listeners.set(event, set);
      return socket;
    },
    off(event: string, fn: Handler) {
      listeners.get(event)?.delete(fn);
      return socket;
    },
    emit(event: string, payload?: unknown) {
      emitted.push({ event, payload });
      return socket;
    },
    disconnect() {
      socket.connected = false;
      return socket;
    },
    connect() {
      socket.connected = true;
      return socket;
    },
  };
  return {
    socket,
    listeners,
    emitted,
    trigger(event: string, ...args: unknown[]) {
      if (event === 'connect') socket.connected = true;
      if (event === 'disconnect') socket.connected = false;
      for (const fn of listeners.get(event) ?? []) {
        fn(...args);
      }
    },
    reset() {
      socket.connected = false;
      listeners.clear();
      emitted.length = 0;
    },
  };
});

vi.mock('@/lib/realtime/socket', () => ({
  getRealtimeSocket: () => fakeSocketState.socket,
  disconnectRealtimeSocket: () => fakeSocketState.socket.disconnect(),
}));

const SHOW_ID = '01960d8a-7f5b-7000-8000-000000000050';
const BOOKING_ID = '01960d8a-7f5b-7000-8000-000000000060';
const EXISTING_ID = '01960d8a-7f5b-7000-8000-000000000061';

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
    name: 'Audi 2',
    capacity: 20,
    layout: {
      rows: ['A', 'B'],
      seatsPerRow: 10,
      aisleAfter: [5],
      tiers: [
        { name: 'CLASSIC', rows: ['A'], price: 20000 },
        { name: 'PRIME', rows: ['B'], price: 32000 },
      ],
      blocked: [],
    },
  },
  tiers: [
    { name: 'CLASSIC', rows: ['A'], pricePaise: 20000 },
    { name: 'PRIME', rows: ['B'], pricePaise: 32000 },
  ],
};

let seatMapRefetchCount = 0;
let heldOnServer: string[] = [];
let holdMode: 'ok' | 'taken' | 'existing' | 'neterr-then-ok' = 'ok';
let netErrOnce = true;
const capturedKeys: string[] = [];
let deletedBookingId: string | null = null;

const server = setupServer(
  http.get(`/api/shows/${SHOW_ID}`, () => HttpResponse.json(showFixture)),
  http.get(`/api/shows/${SHOW_ID}/seats`, () => {
    seatMapRefetchCount += 1;
    return HttpResponse.json({
      showId: SHOW_ID,
      booked: [],
      held: heldOnServer,
      mine: [],
      serverNow: new Date().toISOString(),
    });
  }),
  http.get('/api/me/bookings', () => HttpResponse.json({ items: [], nextCursor: null })),
  http.get(`/api/bookings/${EXISTING_ID}`, () =>
    HttpResponse.json({
      id: EXISTING_ID,
      showId: SHOW_ID,
      status: 'PENDING',
      seats: [{ code: 'A1', tier: 'CLASSIC', pricePaise: 20000 }],
      totalPaise: 20000,
      expiresAt: new Date(Date.now() + 240_000).toISOString(),
      showStartsAt: showFixture.startsAt,
      createdAt: new Date().toISOString(),
    }),
  ),
  http.post('/api/bookings/hold', async ({ request }) => {
    const key = request.headers.get('idempotency-key') ?? '';
    capturedKeys.push(key);
    const body = (await request.json()) as { showId: string; seats: string[] };

    if (holdMode === 'neterr-then-ok' && netErrOnce) {
      netErrOnce = false;
      return HttpResponse.error();
    }

    if (holdMode === 'taken') {
      heldOnServer = ['B2'];
      return HttpResponse.json(
        {
          error: {
            code: 'SEAT_TAKEN',
            message: 'Taken',
            requestId: 'r-taken',
            details: { seats: ['B2'] },
          },
        },
        { status: 409 },
      );
    }

    if (holdMode === 'existing') {
      return HttpResponse.json(
        {
          error: {
            code: 'ACTIVE_HOLD_EXISTS',
            message: 'Already holding',
            requestId: 'r-exist',
            details: { bookingId: EXISTING_ID },
          },
        },
        { status: 409 },
      );
    }

    const total = body.seats.reduce((sum, s) => sum + (s.startsWith('A') ? 20000 : 32000), 0);
    return HttpResponse.json(
      {
        booking: {
          id: BOOKING_ID,
          showId: SHOW_ID,
          status: 'PENDING',
          seats: body.seats.map((code) => ({
            code,
            tier: code.startsWith('A') ? 'CLASSIC' : 'PRIME',
            pricePaise: code.startsWith('A') ? 20000 : 32000,
          })),
          totalPaise: total,
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
          showStartsAt: showFixture.startsAt,
          createdAt: new Date().toISOString(),
        },
        serverNow: new Date().toISOString(),
      },
      { status: 201 },
    );
  }),
  http.delete(`/api/bookings/${BOOKING_ID}/hold`, () => {
    deletedBookingId = BOOKING_ID;
    return new HttpResponse(null, { status: 204 });
  }),
);

function renderPage() {
  const router = createMemoryRouter(
    [
      { path: '/shows/:showId/seats', element: <SeatSelectionPage /> },
      { path: '/login', element: <div>Login Redirect Page</div> },
    ],
    { initialEntries: [`/shows/${SHOW_ID}/seats`] },
  );
  const res = render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
      <ToastViewport />
    </QueryClientProvider>,
  );
  return { ...res, router };
}

describe('SeatSelectionPage', () => {
  beforeAll(() => server.listen());
  afterAll(() => server.close());
  beforeEach(() => {
    sessionStorage.clear();
    seatMapRefetchCount = 0;
    heldOnServer = [];
    holdMode = 'ok';
    netErrOnce = true;
    capturedKeys.length = 0;
    deletedBookingId = null;
    fakeSocketState.reset();
    useSeatSelectionStore.setState({ byShow: {} });
    useHoldStore.setState({ byShow: {}, expiredByShow: {} });
    useToastStore.setState({ items: [] });
    useAuthStore.getState().setSession({
      user: {
        id: '01960d8a-7f5b-7000-8000-000000000099',
        email: 'demo@cinebook.dev',
        name: 'Demo User',
        role: 'USER',
      },
      accessToken: 'tok-123',
      expiresIn: 900,
    });
  });
  afterEach(() => {
    server.resetHandlers();
    vi.useRealTimers();
  });

  it('3. enforces max 6 seats with toast and persists selection in sessionStorage', async () => {
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText('Monsoon Protocol')).toBeInTheDocument();

    for (let i = 1; i <= 7; i++) {
      await user.click(screen.getByRole('button', { name: new RegExp(`Seat A${i},`) }));
    }

    expect(await screen.findByText('You can pick up to 6 seats')).toBeInTheDocument();
    expect(useSeatSelectionStore.getState().byShow[SHOW_ID]).toHaveLength(6);
    expect(sessionStorage.getItem('cb-seat-selection')).toContain('A6');
    expect(sessionStorage.getItem('cb-seat-selection')).not.toContain('A7');
  });

  it('5 & 9. holds seats (201, exact sum total, timer), then releases (DELETE + toast)', async () => {
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText('Monsoon Protocol')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Seat A2,/i }));
    await user.click(screen.getByRole('button', { name: /Seat B2,/i }));
    expect(screen.getByText('₹520')).toBeInTheDocument(); // 200 + 320, NO convenience fee

    await user.click(screen.getByRole('button', { name: 'Hold seats' }));
    expect(await screen.findByTestId('hold-timer-digits')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Continue to payment' })).toHaveAttribute(
      'href',
      `/checkout/${BOOKING_ID}`,
    );

    await user.click(screen.getByRole('button', { name: 'Release seats' }));
    await waitFor(() => expect(deletedBookingId).toBe(BOOKING_ID));
    expect(await screen.findByText('Seats released')).toBeInTheDocument();
    expect(useHoldStore.getState().byShow[SHOW_ID]).toBeUndefined();
  });

  it('6. handles 409 SEAT_TAKEN: deselects seat, marks held, toasts, and refetches seats', async () => {
    const user = userEvent.setup();
    holdMode = 'taken';
    renderPage();
    expect(await screen.findByText('Monsoon Protocol')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Seat B2,/i }));
    const beforeRefetch = seatMapRefetchCount;

    await user.click(screen.getByRole('button', { name: 'Hold seats' }));
    expect(await screen.findByText(/B2 was just taken/i)).toBeInTheDocument();
    expect(useSeatSelectionStore.getState().byShow[SHOW_ID] ?? []).not.toContain('B2');
    await waitFor(() => expect(seatMapRefetchCount).toBeGreaterThan(beforeRefetch));
  });

  it('7. handles 409 ACTIVE_HOLD_EXISTS by loading and displaying the existing hold panel', async () => {
    const user = userEvent.setup();
    holdMode = 'existing';
    renderPage();
    expect(await screen.findByText('Monsoon Protocol')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Seat B3,/i }));
    await user.click(screen.getByRole('button', { name: 'Hold seats' }));

    expect(
      await screen.findByText('You already have seats held for this show.'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('hold-timer-digits')).toBeInTheDocument();
  });

  it('8. reuses the exact same Idempotency-Key when retrying after a network error', async () => {
    const user = userEvent.setup();
    holdMode = 'neterr-then-ok';
    renderPage();
    expect(await screen.findByText('Monsoon Protocol')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Seat A4,/i }));
    await user.click(screen.getByRole('button', { name: 'Hold seats' }));
    expect(await screen.findByText(/Network error/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Hold seats' }));
    expect(await screen.findByTestId('hold-timer-digits')).toBeInTheDocument();

    expect(capturedKeys).toHaveLength(2);
    expect(capturedKeys[0]).toBeTruthy();
    expect(capturedKeys[1]).toBe(capturedKeys[0]);
  });

  it('10. transitions to expired state when HoldTimer reaches 0 and clears on Pick seats again', async () => {
    const user = userEvent.setup();
    useHoldStore.getState().setHold({
      bookingId: BOOKING_ID,
      showId: SHOW_ID,
      seats: [{ code: 'A2', tier: 'CLASSIC', pricePaise: 20000 }],
      totalPaise: 20000,
      expiresAt: new Date(Date.now() - 1000).toISOString(),
      serverNow: new Date().toISOString(),
    });

    renderPage();
    expect(await screen.findByText('YOUR HOLD EXPIRED')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Pick seats again' }));

    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText('YOUR HOLD EXPIRED')).not.toBeInTheDocument();
  });

  it('11. redirects anonymous user to /login?next=… and keeps selection intact', async () => {
    useAuthStore.getState().clearSession();
    const user = userEvent.setup();
    const { router } = renderPage();
    expect(await screen.findByText('Monsoon Protocol')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Seat A3,/i }));
    await user.click(screen.getByRole('button', { name: 'Hold seats' }));

    expect(await screen.findByText('Login Redirect Page')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    expect(router.state.location.search).toContain(encodeURIComponent(`/shows/${SHOW_ID}/seats`));
    expect(useSeatSelectionStore.getState().byShow[SHOW_ID]).toEqual(['A3']);
  });

  it('13. applies seat.locked/released/booked and deselects a selected seat locked by someone else with toast', async () => {
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText('Monsoon Protocol')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Seat A5,/i }));
    expect(useSeatSelectionStore.getState().byShow[SHOW_ID]).toEqual(['A5']);

    await act(async () => {
      fakeSocketState.trigger('seat.locked', {
        showId: SHOW_ID,
        seats: ['A5', 'A6'],
        at: '2026-12-20T12:30:00.000Z',
      });
    });

    expect(await screen.findByText(/A5 just taken/i)).toBeInTheDocument();
    expect(useSeatSelectionStore.getState().byShow[SHOW_ID] ?? []).not.toContain('A5');
    expect(screen.getByRole('button', { name: /Seat A6,.*held/i })).toBeDisabled();

    await act(async () => {
      fakeSocketState.trigger('seat.booked', {
        showId: SHOW_ID,
        seats: ['A6'],
        at: '2026-12-20T12:30:05.000Z',
      });
    });
    expect(screen.getByRole('button', { name: /Seat A6,.*sold/i })).toBeDisabled();

    await act(async () => {
      fakeSocketState.trigger('seat.released', {
        showId: SHOW_ID,
        seats: ['A6'],
        at: '2026-12-20T12:30:10.000Z',
      });
    });
    expect(screen.getByRole('button', { name: /Seat A6,.*available/i })).not.toBeDisabled();
  });

  it('14. shows viewer count badge, Reconnecting… on disconnect, and refetches on reconnect', async () => {
    renderPage();
    expect(await screen.findByText('Monsoon Protocol')).toBeInTheDocument();
    expect(screen.getAllByText('Reconnecting…').length).toBeGreaterThan(0);

    await act(async () => {
      fakeSocketState.trigger('connect');
      fakeSocketState.trigger('show.viewers', { showId: SHOW_ID, count: 2 });
    });
    expect(screen.getAllByText('Live · 2 people on this show').length).toBeGreaterThan(0);

    const beforeDisconnectRefetch = seatMapRefetchCount;
    await act(async () => {
      fakeSocketState.trigger('disconnect');
    });
    expect(screen.getAllByText('Reconnecting…').length).toBeGreaterThan(0);

    await act(async () => {
      fakeSocketState.trigger('connect');
    });
    await waitFor(() => expect(seatMapRefetchCount).toBeGreaterThan(beforeDisconnectRefetch));
  });

  it('15. live feed keeps the last 5 events newest first', async () => {
    renderPage();
    expect(await screen.findByText('Monsoon Protocol')).toBeInTheDocument();

    await act(async () => {
      for (let i = 1; i <= 7; i++) {
        fakeSocketState.trigger('seat.locked', {
          showId: SHOW_ID,
          seats: [`B${i}`],
          at: `2026-12-20T12:30:0${i}.000Z`,
        });
      }
    });

    const feed = screen.getByTestId('live-feed');
    const rows = Array.from(feed.querySelectorAll('li'));
    expect(rows).toHaveLength(5);
    expect(rows[0]!.textContent).toContain('B7');
    expect(rows[4]!.textContent).toContain('B3');
    expect(feed.textContent).not.toContain('B2');
    expect(feed.textContent).not.toContain('B1');
  });
});
