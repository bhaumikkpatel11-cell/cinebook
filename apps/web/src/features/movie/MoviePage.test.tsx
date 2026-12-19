import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createQueryClient } from '@/lib/api/queryClient';
import { getNextIstDays } from '@/lib/format';
import MoviePage from './MoviePage';

const MOVIE_ID = '01960d8a-7f5b-7000-8000-000000000001';
const requestedDates: string[] = [];

const server = setupServer(
  http.get(`/api/movies/${MOVIE_ID}`, () =>
    HttpResponse.json({
      id: MOVIE_ID,
      tmdbId: -1,
      title: 'Monsoon Protocol',
      overview: 'A coastal radar thriller.',
      runtimeMin: 142,
      releaseDate: '2026-12-04',
      certification: 'UA',
      languages: ['Hindi'],
      genres: ['Thriller'],
      posterUrl: null,
      backdropUrl: null,
      rating: 8.4,
      popularity: 98.5,
      trailerYoutubeKey: null,
      status: 'NOW_SHOWING',
      source: 'FALLBACK',
      version: 1,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    }),
  ),
  http.get(`/api/movies/${MOVIE_ID}/shows`, ({ request }) => {
    const date = new URL(request.url).searchParams.get('date') ?? '';
    requestedDates.push(date);
    return HttpResponse.json([
      {
        theater: {
          id: '01960d8a-7f5b-7000-8000-000000000020',
          name: 'Orion Luxe Cinemas',
          address: 'Rajajinagar',
          amenities: ['Dolby Atmos'],
        },
        shows: [
          {
            id: '01960d8a-7f5b-7000-8000-000000000030',
            startsAt: '2026-12-21T10:30:00.000Z',
            format: '2D',
            language: 'Hindi',
            screenName: 'Audi 2',
          },
        ],
      },
    ]);
  }),
);

describe('MoviePage', () => {
  beforeAll(() => server.listen());
  afterAll(() => server.close());
  afterEach(() => {
    server.resetHandlers();
    requestedDates.length = 0;
  });

  it('updates ?date= and refetches shows when clicking a date chip', async () => {
    const user = userEvent.setup();
    const days = getNextIstDays(7);
    const tomorrow = days[1]!;

    const router = createMemoryRouter([{ path: '/movies/:id', element: <MoviePage /> }], {
      initialEntries: [`/movies/${MOVIE_ID}?city=bengaluru`],
    });

    render(
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('Orion Luxe Cinemas')).toBeInTheDocument();
    const tomorrowBtn = screen.getByRole('button', {
      name: new RegExp(`${tomorrow.weekday}.*${tomorrow.dayNum}`, 'i'),
    });
    await user.click(tomorrowBtn);

    await waitFor(() => {
      expect(router.state.location.search).toContain(`date=${tomorrow.date}`);
      expect(requestedDates).toContain(tomorrow.date);
    });
  });
});
