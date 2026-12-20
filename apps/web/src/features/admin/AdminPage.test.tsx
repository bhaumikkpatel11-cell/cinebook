import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ToastViewport, useToastStore } from '@/design/components';
import { createQueryClient } from '@/lib/api/queryClient';
import { useAuthStore } from '@/lib/auth/store';
import { routes as adminRoutes } from './routes';

const SHOW_ID = '01960d8a-7f5b-7000-8000-000000000501';
const MOVIE_ID = '01960d8a-7f5b-7000-8000-000000000502';
const THEATER_ID = '01960d8a-7f5b-7000-8000-000000000503';
const SCREEN_ID = '01960d8a-7f5b-7000-8000-000000000504';

let dlqReplayCalls = 0;

const server = setupServer(
  http.get('/api/admin/stats', () =>
    HttpResponse.json({
      bookingsToday: 42,
      ticketsToday: 38,
      activeHolds: 5,
      holdsOk: 50,
      holdConflicts: 12,
      redisConflicts: 10,
      dbConflicts: 2,
      redisBypassed: 0,
      idemReplays: 3,
      expiredToday: 4,
      outboxLagMs: 12,
    }),
  ),
  http.get('/api/admin/payments/stats', () =>
    HttpResponse.json({
      revenueTodayPaise: 79000000,
      refundsTodayPaise: 32000,
      paymentsToday: { succeeded: 38, failed: 3, refunded: 1 },
      reconciled: { rule1: 1, rule2: 0, rule3: 0 },
      anomalies: 0,
    }),
  ),
  http.get('/api/admin/stats/conflicts', () =>
    HttpResponse.json({
      minutes: 32,
      peak: 15,
      buckets: Array.from({ length: 32 }, (_, i) => ({
        epochMinute: 1000 + i,
        label: `18:${String(i).padStart(2, '0')}`,
        count: i === 20 ? 15 : 0,
      })),
    }),
  ),
  http.get('/api/admin/health', () =>
    HttpResponse.json({
      booking: {
        status: 'ok',
        latencyMs: 18,
        replicas: [
          { url: 'http://booking-1:4003', status: 'ok', latencyMs: 14 },
          { url: 'http://booking-2:4003', status: 'ok', latencyMs: 18 },
        ],
      },
    }),
  ),
  http.get('/api/admin/system/streams', () =>
    HttpResponse.json({
      streams: [
        {
          name: 'stream:booking',
          length: 12,
          groups: [{ name: 'realtime', consumers: 2, pending: 0, lag: 0 }],
        },
      ],
      dlqLength: 1,
      dlqEntries: [
        {
          id: '1700000000000-0',
          stream: 'stream:booking',
          group: 'notification',
          error: 'smtp timeout',
          eventType: 'booking.confirmed',
          occurredAt: '2026-12-20T12:00:00.000Z',
        },
      ],
    }),
  ),
  http.post('/api/admin/system/dlq/:id/replay', () => {
    dlqReplayCalls += 1;
    return HttpResponse.json({ replayed: true, stream: 'stream:booking', streamId: '1-0' });
  }),
  http.get('/api/admin/shows', () =>
    HttpResponse.json({
      items: [
        {
          id: SHOW_ID,
          startsAt: '2026-12-20T13:00:00.000Z',
          endsAt: '2026-12-20T15:30:00.000Z',
          format: '2D',
          language: 'English',
          status: 'SCHEDULED',
          version: 1,
          movieId: MOVIE_ID,
          movieTitle: 'Monsoon Protocol',
          theaterId: THEATER_ID,
          theaterName: 'Orion Luxe',
          cityName: 'Bengaluru',
          screenId: SCREEN_ID,
          screenName: 'Audi 1',
          screenCapacity: 100,
        },
      ],
      nextCursor: null,
    }),
  ),
  http.get('/api/admin/shows/stats', () =>
    HttpResponse.json({
      [SHOW_ID]: { sold: 40, held: 5, revenuePaise: 1280000 },
    }),
  ),
  http.post('/api/admin/shows', () =>
    HttpResponse.json(
      {
        error: {
          code: 'SHOW_OVERLAP',
          message: 'Overlaps another show',
          requestId: 'r-ov',
        },
      },
      { status: 409 },
    ),
  ),
  http.get('/api/admin/movies', () =>
    HttpResponse.json({
      items: [
        {
          id: MOVIE_ID,
          title: 'Monsoon Protocol',
          overview: 'Cyber thriller',
          runtimeMin: 140,
          status: 'NOW_SHOWING',
          genres: ['Sci-Fi'],
          languages: ['English'],
          version: 1,
        },
      ],
      nextCursor: null,
    }),
  ),
  http.patch(`/api/admin/movies/${MOVIE_ID}`, () =>
    HttpResponse.json(
      {
        error: {
          code: 'VERSION_CONFLICT',
          message: 'Version conflict',
          requestId: 'r-vc',
        },
      },
      { status: 409 },
    ),
  ),
  http.get('/api/admin/theaters', () =>
    HttpResponse.json({
      items: [
        {
          id: THEATER_ID,
          cityId: '01960d8a-7f5b-7000-8000-000000000599',
          cityName: 'Bengaluru',
          citySlug: 'bengaluru',
          slug: 'orion-luxe',
          name: 'Orion Luxe',
          address: 'Rajajinagar',
          amenities: [],
          version: 1,
          screens: [
            {
              id: SCREEN_ID,
              name: 'Audi 1',
              capacity: 20,
              version: 1,
              layout: {
                rows: ['A'],
                seatsPerRow: 5,
                tiers: [{ name: 'CLASSIC', rows: ['A'], price: 20000 }],
              },
            },
          ],
        },
      ],
    }),
  ),
);

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  dlqReplayCalls = 0;
  useToastStore.setState({ items: [] });
});
afterAll(() => server.close());

beforeEach(() => {
  useAuthStore.setState({
    status: 'authenticated',
    user: {
      id: '01960d8a-7f5b-7000-8000-000000000099',
      email: 'admin@cinebook.dev',
      name: 'Admin',
      role: 'ADMIN',
    },
    accessToken: 'tok-admin',
  });
});

function renderAdmin(initialPath = '/admin') {
  const router = createMemoryRouter(
    [...adminRoutes, { path: '/login', element: <div>LOGIN</div> }],
    { initialEntries: [initialPath] },
  );
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
      <ToastViewport />
    </QueryClientProvider>,
  );
}

describe('AdminPage', () => {
  it('11. shows 403 for USER and renders overview KPIs, chart, and tables for ADMIN', async () => {
    useAuthStore.setState({
      status: 'authenticated',
      user: {
        id: '01960d8a-7f5b-7000-8000-000000000011',
        email: 'user@cinebook.dev',
        name: 'User',
        role: 'USER',
      },
      accessToken: 'tok-user',
    });

    const first = renderAdmin('/admin');
    expect(await screen.findByText(/403 · ADMINS ONLY/i)).toBeInTheDocument();
    first.unmount();

    useAuthStore.setState({
      status: 'authenticated',
      user: {
        id: '01960d8a-7f5b-7000-8000-000000000099',
        email: 'admin@cinebook.dev',
        name: 'Admin',
        role: 'ADMIN',
      },
      accessToken: 'tok-admin',
    });

    renderAdmin('/admin');
    expect(await screen.findByText('OVERVIEW', undefined, { timeout: 5000 })).toBeInTheDocument();
    expect(await screen.findByText('42')).toBeInTheDocument();
    expect(await screen.findByText('₹7.9L')).toBeInTheDocument();
    expect(await screen.findByText('Monsoon Protocol')).toBeInTheDocument();
    expect(await screen.findByText(/peak 15/i)).toBeInTheDocument();
  });

  it('12. shows VERSION_CONFLICT reload banner on movies edit and inline SHOW_OVERLAP on shows create', async () => {
    const user = userEvent.setup();
    renderAdmin('/admin/movies');
    expect(await screen.findByText('Monsoon Protocol')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(
      await screen.findByText(/Someone else changed this movie\. Reload to see their changes\./i),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();

    // Now test SHOW_OVERLAP on Shows page
    renderAdmin('/admin/shows');
    expect((await screen.findAllByText('SHOWS')).length).toBeGreaterThan(0);
    await user.click(screen.getAllByRole('button', { name: '+ New show' })[0]!);
    await user.click(screen.getByRole('button', { name: 'Create show' }));
    expect(await screen.findByText(/Overlaps another scheduled show/i)).toBeInTheDocument();
  });

  it('13. DLQ replay asks for confirmation and calls the replay endpoint once', async () => {
    const user = userEvent.setup();
    renderAdmin('/admin/health');
    expect(await screen.findByText('booking.confirmed')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Replay' }));
    expect(await screen.findByText(/Replay DLQ event\?/i)).toBeInTheDocument();
    expect(dlqReplayCalls).toBe(0);

    await user.click(screen.getByRole('button', { name: 'Confirm replay' }));
    await waitFor(() => expect(dlqReplayCalls).toBe(1));
  });
});
