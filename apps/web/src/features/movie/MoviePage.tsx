import { useState } from 'react';
import { MovieDetail, TheaterShows } from '@cinebook/contracts/catalog';
import { useQuery } from '@tanstack/react-query';
import { Play, Star } from 'lucide-react';
import { Link, useParams, useSearchParams } from 'react-router';
import { z } from 'zod';
import {
  Button,
  Card,
  DotHeading,
  DotPoster,
  EmptyState,
  ErrorState,
  Modal,
  Pill,
  Skeleton,
} from '@/design/components';
import { apiFetch } from '@/lib/api/client';
import { useCityStore } from '@/lib/city';
import { formatRuntime, formatShowTimeIst, getNextIstDays, getTodayIstDate } from '@/lib/format';

const TheaterShowsResponse = z.array(TheaterShows);

export const movieKeys = {
  detail: (id: string) => ['movie', id] as const,
  shows: (id: string, city: string, date: string) => ['movie-shows', id, city, date] as const,
};

export default function MoviePage() {
  const { id = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const cityStore = useCityStore((s) => s.city);
  const activeCity = (searchParams.get('city') || cityStore || 'bengaluru').toLowerCase();

  const days = getNextIstDays(7);
  const selectedDate = searchParams.get('date') || getTodayIstDate();
  const [trailerOpen, setTrailerOpen] = useState(false);

  const movieQuery = useQuery({
    queryKey: movieKeys.detail(id),
    enabled: Boolean(id),
    queryFn: ({ signal }) => apiFetch(`/movies/${id}`, { schema: MovieDetail, signal }),
  });

  const showsQuery = useQuery({
    queryKey: movieKeys.shows(id, activeCity, selectedDate),
    enabled: Boolean(id),
    queryFn: ({ signal }) =>
      apiFetch(
        `/movies/${id}/shows?city=${encodeURIComponent(activeCity)}&date=${encodeURIComponent(selectedDate)}`,
        { schema: TheaterShowsResponse, signal },
      ),
  });

  const selectDate = (date: string) => {
    const next = new URLSearchParams(searchParams);
    next.set('date', date);
    setSearchParams(next, { replace: true });
  };

  if (movieQuery.isLoading) {
    return (
      <div className="flex flex-col gap-8">
        <div className="grid grid-cols-1 gap-8 md:grid-cols-[260px_1fr]">
          <Skeleton className="aspect-[3/4] w-full rounded-[22px]" />
          <div className="flex flex-col gap-4 pt-6">
            <Skeleton className="h-6 w-2/3" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-20 w-5/6" />
          </div>
        </div>
      </div>
    );
  }

  if (movieQuery.isError || !movieQuery.data) {
    return (
      <ErrorState
        message={movieQuery.error?.message ?? 'Movie could not be loaded.'}
        requestId={
          movieQuery.error && 'requestId' in movieQuery.error
            ? String(movieQuery.error.requestId ?? '')
            : undefined
        }
        onRetry={() => void movieQuery.refetch()}
      />
    );
  }

  const movie = movieQuery.data;

  return (
    <div className="flex flex-col gap-12">
      {/* Movie hero */}
      <section className="grid grid-cols-1 items-start gap-8 md:grid-cols-[260px_1fr]">
        <DotPoster
          movieId={movie.id}
          title={movie.title}
          posterUrl={movie.posterUrl}
          className="mx-auto w-full max-w-[260px]"
        />

        <div className="flex flex-col items-start gap-5 pt-2">
          <div className="flex flex-wrap items-center gap-2">
            {movie.rating !== null ? (
              <Pill>
                <Star className="h-3 w-3 fill-current" aria-hidden="true" />
                <span>{movie.rating.toFixed(1)}</span>
              </Pill>
            ) : null}
            {movie.certification ? <Pill>{movie.certification}</Pill> : null}
            <Pill>{formatRuntime(movie.runtimeMin)}</Pill>
            {movie.genres.length > 0 ? <Pill>{movie.genres.join(' · ')}</Pill> : null}
            {movie.languages.length > 0 ? <Pill>{movie.languages.join(' · ')}</Pill> : null}
          </div>

          <DotHeading as="h1" className="text-[clamp(2.4rem,5vw,4.1rem)]">
            {movie.title}
          </DotHeading>

          {movie.overview ? (
            <p className="max-w-2xl text-[15px] leading-relaxed text-muted">{movie.overview}</p>
          ) : null}

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button
              variant="accent"
              size="lg"
              onClick={() =>
                document.getElementById('shows')?.scrollIntoView({ behavior: 'smooth' })
              }
            >
              Book tickets
            </Button>

            {movie.trailerYoutubeKey ? (
              <Button variant="outline" size="lg" onClick={() => setTrailerOpen(true)}>
                <Play className="h-4 w-4" aria-hidden="true" />
                Watch trailer
              </Button>
            ) : null}
          </div>
        </div>
      </section>

      {/* Showtimes */}
      <section id="shows" className="flex flex-col gap-6 scroll-mt-8">
        <DotHeading as="h2" className="text-2xl sm:text-3xl">
          PICK A SHOW
        </DotHeading>

        {/* Date strip */}
        <div className="flex flex-wrap items-center gap-2.5" role="group" aria-label="Select date">
          {days.map((day) => {
            const active = day.date === selectedDate;
            return (
              <button
                key={day.date}
                type="button"
                aria-pressed={active}
                onClick={() => selectDate(day.date)}
                className={[
                  'flex min-h-[64px] min-w-[58px] flex-col items-center justify-center rounded-[16px] border px-3 py-2 transition cursor-pointer',
                  active
                    ? 'border-transparent bg-btn text-btn-ink'
                    : 'border-line bg-surface text-text hover:bg-surface-2',
                ].join(' ')}
              >
                <span
                  className={[
                    'font-mono text-[10px] tracking-wider opacity-80',
                    active ? 'text-btn-ink' : 'text-muted',
                  ].join(' ')}
                >
                  {day.weekday}
                </span>
                <span
                  className={[
                    'font-dot text-xl font-black leading-tight',
                    active ? 'text-btn-ink' : 'text-text',
                  ].join(' ')}
                >
                  {day.dayNum}
                </span>
              </button>
            );
          })}
        </div>

        {/* Single-state legend until booking availability arrives in Phase 5 */}
        <div className="flex items-center gap-2 text-xs text-muted">
          <span
            className="inline-block h-3 w-3 rounded-full border-2 border-green"
            aria-hidden="true"
          />
          <span>Plenty of seats</span>
        </div>

        {/* Theater list */}
        {showsQuery.isLoading ? (
          <div className="flex flex-col gap-3">
            {Array.from({ length: 3 }, (_, idx) => (
              <Skeleton key={idx} className="h-24 w-full rounded-[22px]" />
            ))}
          </div>
        ) : showsQuery.isError ? (
          <ErrorState
            message={showsQuery.error.message}
            onRetry={() => void showsQuery.refetch()}
          />
        ) : (showsQuery.data?.length ?? 0) === 0 ? (
          <EmptyState
            title="No shows on this date"
            description="Pick another day or switch cities to see available showtimes."
          />
        ) : (
          <div className="flex flex-col gap-3">
            {showsQuery.data!.map((group) => (
              <Card
                key={group.theater.id}
                className="flex flex-col justify-between gap-4 p-5 sm:flex-row sm:items-center"
              >
                <div className="flex flex-col gap-1">
                  <h3 className="text-base font-semibold text-text">{group.theater.name}</h3>
                  <p className="text-xs text-muted">
                    {group.theater.address}
                    {group.theater.amenities.length > 0
                      ? ` · ${group.theater.amenities.slice(0, 3).join(' · ')}`
                      : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  {group.shows.map((slot) => (
                    <Link
                      key={slot.id}
                      to={`/shows/${slot.id}/seats`}
                      className="inline-flex min-h-[54px] min-w-[116px] flex-col items-center justify-center rounded-[14px] border border-green/70 bg-bg px-3.5 py-2 text-center transition hover:bg-green/10"
                    >
                      <span className="text-xs font-bold text-text">
                        {formatShowTimeIst(slot.startsAt)}
                      </span>
                      <span className="whitespace-nowrap font-mono text-[10px] text-muted">
                        {slot.format} · {slot.screenName}
                      </span>
                    </Link>
                  ))}
                </div>
              </Card>
            ))}
          </div>
        )}
      </section>

      {movie.trailerYoutubeKey ? (
        <Modal
          open={trailerOpen}
          onClose={() => setTrailerOpen(false)}
          title={`${movie.title} trailer`}
        >
          <div className="aspect-video w-full overflow-hidden rounded-[16px] bg-black">
            <iframe
              className="h-full w-full"
              src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(movie.trailerYoutubeKey)}`}
              title={`${movie.title} official trailer`}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
            />
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
