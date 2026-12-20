import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createQueryClient } from '@/lib/api/queryClient';
import { ToastViewport, useToastStore } from '@/design/components';
import MyBookingsPage from './MyBookingsPage';

const requests: string[] = [];

const item1 = {
  id: '01960d8a-7f5b-7000-8000-000000000201',
  showId: '01960d8a-7f5b-7000-8000-000000000050',
  status: 'CONFIRMED',
  seats: [{ code: 'F7', tier: 'PRIME', pricePaise: 32000 }],
  totalPaise: 32000,
  expiresAt: '2026-12-25T13:00:00.000Z',
  showStartsAt: '2026-12-25T13:00:00.000Z',
  createdAt: '2026-12-20T10:00:00.000Z',
  movieTitle: 'Monsoon Protocol',
  theaterName: 'Orion Luxe Cinemas',
};

const item2 = {
  ...item1,
  id: '01960d8a-7f5b-7000-8000-000000000202',
  movieTitle: 'Orbit 9',
};

const server = setupServer(
  http.get('/api/me/bookings', ({ request }) => {
    const url = new URL(request.url);
    requests.push(url.search);
    const status = url.searchParams.get('status');
    const cursor = url.searchParams.get('cursor');

    if (status === 'upcoming') {
      if (!cursor) {
        return HttpResponse.json({ items: [item1], nextCursor: 'page-2' });
      }
      return HttpResponse.json({ items: [item2], nextCursor: null });
    }
    return HttpResponse.json({ items: [], nextCursor: null });
  }),
);

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  requests.length = 0;
});
afterAll(() => server.close());

describe('MyBookingsPage', () => {
  it('12. changes ?tab= and query, appends next cursor page on Load more, and shows empty states', async () => {
    const user = userEvent.setup();
    const qc = createQueryClient();
    const router = createMemoryRouter([{ path: '/bookings', element: <MyBookingsPage /> }], {
      initialEntries: ['/bookings'],
    });
    render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('Monsoon Protocol')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Load more/i }));
    expect(await screen.findByText('Orbit 9')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Cancelled' }));
    await waitFor(() => expect(router.state.location.search).toBe('?tab=cancelled'));
    expect(await screen.findByText('No cancelled bookings')).toBeInTheDocument();
    expect(requests.some((q) => q.includes('status=cancelled'))).toBe(true);
  });

  it('17b. displays EXPIRED badge (not 0:00 left) for a PENDING booking past expiresAt', async () => {
    const expiredPending = {
      ...item1,
      id: '01960d8a-7f5b-7000-8000-000000000299',
      status: 'PENDING',
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      movieTitle: 'Expired Hold Movie',
    };
    server.use(
      http.get('/api/me/bookings', () =>
        HttpResponse.json({ items: [expiredPending], nextCursor: null }),
      ),
    );

    const qc = createQueryClient();
    const router = createMemoryRouter([{ path: '/bookings', element: <MyBookingsPage /> }], {
      initialEntries: ['/bookings'],
    });
    render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('Expired Hold Movie')).toBeInTheDocument();
    const badge = screen.getByText('EXPIRED');
    expect(badge).toBeInTheDocument();
    // Part 0.4: EXPIRED badge uses high-contrast amber-ink text token.
    expect(badge.className).toContain('text-amber-ink');
    expect(screen.queryByText(/0:00 left/i)).not.toBeInTheDocument();
  });

  it('15. renders phone booking title with line-clamp-2 and top full-width toast on small screens', async () => {
    useToastStore.getState().push('Saved changes', 'success');
    const qc = createQueryClient();
    const router = createMemoryRouter([{ path: '/bookings', element: <MyBookingsPage /> }], {
      initialEntries: ['/bookings'],
    });
    render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
        <ToastViewport />
      </QueryClientProvider>,
    );

    const titleEl = await screen.findByText('Monsoon Protocol');
    expect(titleEl.className).toContain('line-clamp-2');

    const viewport = screen.getByText('Saved changes').closest('[aria-live="polite"]');
    expect(viewport?.className).toContain('top-4');
    expect(viewport?.className).toContain('left-4');
    expect(viewport?.className).toContain('right-4');
    useToastStore.setState({ items: [] });
  });
});
