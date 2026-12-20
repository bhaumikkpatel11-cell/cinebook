import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ToastViewport } from '@/design/components';
import { createQueryClient } from '@/lib/api/queryClient';
import DemoPage from './DemoPage';

const RUN_ID = '01960d8a-7f5b-7000-8000-000000000801';
const BUSY_ID = '01960d8a-7f5b-7000-8000-000000000802';
let postMode: 'ok' | 'busy' = 'ok';

const server = setupServer(
  http.post('/api/demo/race', () => {
    if (postMode === 'busy') {
      return HttpResponse.json(
        {
          error: {
            code: 'DEMO_BUSY',
            message: 'Busy',
            requestId: 'r-busy',
            details: { runId: BUSY_ID },
          },
        },
        { status: 409 },
      );
    }
    return HttpResponse.json({ runId: RUN_ID }, { status: 202 });
  }),
  http.get(`/api/demo/race/${RUN_ID}`, ({ request }) => {
    const since = Number(new URL(request.url).searchParams.get('since') ?? 0);
    const all = [
      { i: 0, status: 201, ms: 42, servedBy: 'booking-2' },
      ...Array.from({ length: 99 }, (_, k) => ({
        i: k + 1,
        status: 409,
        ms: 15 + k,
        servedBy: 'booking-1',
      })),
    ];
    return HttpResponse.json({
      runId: RUN_ID,
      status: 'done',
      n: 100,
      mode: 'normal',
      results: all.slice(since),
      summary: {
        success: 1,
        conflicts: 99,
        other: 0,
        doubleBookings: 0,
        p50: 40,
        p95: 90,
        p99: 112,
        durationMs: 220,
        servedBy: { 'booking-1': 50, 'booking-2': 50 },
        activeRowsForSeat: 1,
        winnerCode: 'b_9f21',
      },
    });
  }),
  http.get(`/api/demo/race/${BUSY_ID}`, () =>
    HttpResponse.json({
      runId: BUSY_ID,
      status: 'done',
      n: 100,
      mode: 'redis-off',
      results: [{ i: 0, status: 201, ms: 55, servedBy: 'booking-3' }],
      summary: {
        success: 1,
        conflicts: 99,
        other: 0,
        doubleBookings: 0,
        p50: 60,
        p95: 130,
        p99: 160,
        durationMs: 310,
        servedBy: { 'booking-3': 100 },
        activeRowsForSeat: 1,
        winnerCode: 'b_1234',
      },
    }),
  ),
);

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  postMode = 'ok';
});
afterAll(() => server.close());

function renderDemo() {
  const router = createMemoryRouter([{ path: '/demo', element: <DemoPage /> }], {
    initialEntries: ['/demo'],
  });
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
      <ToastViewport />
    </QueryClientProvider>,
  );
}

describe('DemoPage', () => {
  it('14. streams race results into grid, updates stats/terminal, and follows DEMO_BUSY runs', async () => {
    const user = userEvent.setup();
    renderDemo();

    await user.click(screen.getByRole('button', { name: '100' }));
    await user.click(screen.getByRole('button', { name: /Run test/i }));

    await waitFor(() => expect(screen.getByTestId('demo-success-count')).toHaveTextContent('1'));
    expect(screen.getByTestId('demo-conflict-count')).toHaveTextContent('99');
    expect(screen.getByTestId('demo-double-count')).toHaveTextContent('0');
    expect(screen.getByTestId('demo-p95')).toHaveTextContent('90ms');
    expect(screen.getByTestId('demo-terminal')).toHaveTextContent('exactly one booking for E7');
    expect(screen.getByTestId('demo-terminal')).toHaveTextContent('booking-2');

    postMode = 'busy';
    await user.click(screen.getByRole('button', { name: /Run test/i }));
    expect(
      await screen.findByText(/Someone else is running the demo — watching their run/i),
    ).toBeInTheDocument();
  });
});
