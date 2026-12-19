import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createQueryClient } from '@/lib/api/queryClient';
import HomePage from './HomePage';

const sampleMovie = {
  id: '01960d8a-7f5b-7000-8000-000000000001',
  tmdbId: -1,
  title: 'Monsoon Protocol',
  runtimeMin: 142,
  releaseDate: '2026-12-04',
  certification: 'UA',
  languages: ['Hindi'],
  genres: ['Thriller'],
  posterUrl: null,
  rating: 8.4,
  popularity: 98.5,
  status: 'NOW_SHOWING',
  source: 'FALLBACK',
};

const server = setupServer(
  http.get('/api/cities', () =>
    HttpResponse.json([
      {
        id: '01960d8a-7f5b-7000-8000-000000000010',
        slug: 'bengaluru',
        name: 'Bengaluru',
        state: 'KA',
      },
    ]),
  ),
  http.get('/api/movies', ({ request }) => {
    const q = new URL(request.url).searchParams.get('q') ?? '';
    if (q === 'zzz-missing') {
      return HttpResponse.json({ items: [], nextCursor: null });
    }
    return HttpResponse.json({ items: [sampleMovie], nextCursor: null });
  }),
);

describe('HomePage', () => {
  beforeAll(() => server.listen());
  afterAll(() => server.close());
  afterEach(() => server.resetHandlers());

  it('renders movies, debounces search into ?q=, and shows empty state for no results', async () => {
    const user = userEvent.setup();
    const router = createMemoryRouter([{ path: '/', element: <HomePage /> }], {
      initialEntries: ['/'],
    });

    render(
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('Monsoon Protocol')).toBeInTheDocument();

    const search = screen.getByRole('searchbox', { name: /Search movies/i });
    await user.type(search, 'zzz-missing');

    await waitFor(
      () => {
        expect(router.state.location.search).toContain('q=zzz-missing');
      },
      { timeout: 1500 },
    );

    expect(await screen.findByText(/No movies found/i)).toBeInTheDocument();
  });
});
