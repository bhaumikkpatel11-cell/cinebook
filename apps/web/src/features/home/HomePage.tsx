import { useEffect, useRef, useState } from 'react';
import { City, MovieSummary } from '@cinebook/contracts/catalog';
import { cursorPage } from '@cinebook/contracts/common';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { MapPin, Search } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { z } from 'zod';
import {
  AsciiArt,
  Chip,
  DotHeading,
  DotPoster,
  EmptyState,
  ErrorState,
  Skeleton,
} from '@/design/components';
import { RISE_STAGGER_MS } from '@/design/motion';
import { apiFetch } from '@/lib/api/client';
import { useCityStore } from '@/lib/city';
import { formatRuntime } from '@/lib/format';

const CitiesResponse = z.array(City);
const MoviePageSchema = cursorPage(MovieSummary);

export const homeKeys = {
  cities: ['cities'] as const,
  movies: (params: { city: string; genre: string; q: string }) => ['movies', params] as const,
};

const GENRES = ['All', 'Action', 'Drama', 'Thriller', 'Comedy', 'Sci-Fi', 'Mystery', 'Romance'];

export default function HomePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const cityStore = useCityStore((s) => s.city);
  const setCityStore = useCityStore((s) => s.setCity);

  const urlCity = searchParams.get('city');
  const activeCity = (urlCity || cityStore || 'bengaluru').toLowerCase();
  const activeGenre = searchParams.get('genre') ?? '';
  const urlQuery = searchParams.get('q') ?? '';

  const [searchInput, setSearchInput] = useState(urlQuery);
  const [cityOpen, setCityOpen] = useState(false);
  const cityMenuRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const animatedOnceRef = useRef(false);

  // Sync store if URL specifies city.
  useEffect(() => {
    if (urlCity && urlCity.toLowerCase() !== cityStore) {
      setCityStore(urlCity);
    }
  }, [urlCity, cityStore, setCityStore]);

  // Keep input synced with URL back/forward navigation.
  useEffect(() => {
    setSearchInput(urlQuery);
  }, [urlQuery]);

  // Debounce search input -> ?q= after 300ms.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const trimmed = searchInput.trim();
      if (trimmed === urlQuery) return;
      const next = new URLSearchParams(searchParams);
      if (trimmed) {
        next.set('q', trimmed);
      } else {
        next.delete('q');
      }
      setSearchParams(next, { replace: true });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (!cityOpen) return;
    const onClick = (e: MouseEvent) => {
      if (cityMenuRef.current && !cityMenuRef.current.contains(e.target as Node)) {
        setCityOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCityOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [cityOpen]);

  const citiesQuery = useQuery({
    queryKey: homeKeys.cities,
    queryFn: ({ signal }) => apiFetch('/cities', { schema: CitiesResponse, signal }),
  });

  const moviesQuery = useInfiniteQuery({
    queryKey: homeKeys.movies({ city: activeCity, genre: activeGenre, q: urlQuery }),
    initialPageParam: '' as string,
    queryFn: ({ pageParam, signal }) => {
      const qs = new URLSearchParams();
      if (activeCity) qs.set('city', activeCity);
      if (activeGenre) qs.set('genre', activeGenre);
      if (urlQuery) qs.set('q', urlQuery);
      if (pageParam) qs.set('cursor', pageParam);
      qs.set('limit', '12');
      return apiFetch(`/movies?${qs.toString()}`, { schema: MoviePageSchema, signal });
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  const movies = moviesQuery.data?.pages.flatMap((p) => p.items) ?? [];

  useEffect(() => {
    if (movies.length > 0 && !animatedOnceRef.current) {
      animatedOnceRef.current = true;
    }
  }, [movies.length]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !moviesQuery.hasNextPage || moviesQuery.isFetchingNextPage) return;
    if (typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          void moviesQuery.fetchNextPage();
        }
      },
      { rootMargin: '200px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [moviesQuery.hasNextPage, moviesQuery.isFetchingNextPage, moviesQuery.fetchNextPage]);

  const selectCity = (slug: string) => {
    setCityStore(slug);
    const next = new URLSearchParams(searchParams);
    next.set('city', slug);
    setSearchParams(next, { replace: true });
    setCityOpen(false);
  };

  const selectGenre = (genre: string) => {
    const next = new URLSearchParams(searchParams);
    if (!genre || genre === 'All') {
      next.delete('genre');
    } else {
      next.set('genre', genre);
    }
    setSearchParams(next, { replace: true });
  };

  const currentCityLabel =
    citiesQuery.data?.find((c) => c.slug === activeCity)?.name ??
    activeCity.charAt(0).toUpperCase() + activeCity.slice(1);

  return (
    <div className="flex flex-col gap-12">
      {/* Hero section */}
      <section className="grid min-h-[410px] grid-cols-1 items-center gap-8 pt-4 min-[900px]:grid-cols-[1.3fr_0.7fr]">
        <div className="flex flex-col items-start gap-5">
          <div className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-3.5 py-1.5 text-xs font-medium text-muted">
            <span className="h-2 w-2 rounded-full bg-green cb-animate-blink" aria-hidden="true" />
            <span>Seats update live</span>
          </div>

          <DotHeading as="h1" className="text-[clamp(3.2rem,7vw,5.4rem)] leading-[0.94]">
            NOW
            <br />
            SHOWING
          </DotHeading>

          <p className="max-w-lg text-[15px] leading-relaxed text-muted">
            Pick a movie, grab your seats before anyone else, and get a ticket in seconds. Seats
            hold for 5 minutes while you pay.
          </p>

          {/* Search + city picker */}
          <div className="flex w-full max-w-xl flex-wrap items-center gap-3">
            <label className="relative flex min-w-[220px] flex-1 items-center">
              <Search
                className="pointer-events-none absolute left-4 h-4 w-4 text-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search movies..."
                aria-label="Search movies"
                className="min-h-11 w-full rounded-full border border-line bg-surface pl-11 pr-4 text-sm text-text placeholder:text-muted transition hover:border-line-strong"
              />
            </label>

            <div className="relative" ref={cityMenuRef}>
              <button
                type="button"
                aria-haspopup="listbox"
                aria-expanded={cityOpen}
                onClick={() => setCityOpen((o) => !o)}
                className="inline-flex min-h-11 items-center gap-2 rounded-full border border-line bg-surface px-4 text-sm font-semibold text-text transition hover:bg-surface-2 cursor-pointer"
              >
                <MapPin className="h-4 w-4 text-muted" aria-hidden="true" />
                <span>{currentCityLabel}</span>
              </button>

              {cityOpen ? (
                <ul
                  role="listbox"
                  aria-label="Select city"
                  className="absolute right-0 z-30 mt-2 w-48 rounded-[18px] border border-line-strong bg-surface p-1.5 shadow-xl"
                >
                  {(citiesQuery.data ?? []).map((city) => (
                    <li key={city.id}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={city.slug === activeCity}
                        onClick={() => selectCity(city.slug)}
                        className={[
                          'flex min-h-11 w-full items-center justify-between rounded-[12px] px-3 text-left text-sm transition cursor-pointer',
                          city.slug === activeCity
                            ? 'bg-btn text-btn-ink font-semibold'
                            : 'text-text hover:bg-surface-2',
                        ].join(' ')}
                      >
                        <span>{city.name}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </div>

          {/* Genre chips */}
          <div
            className="flex flex-wrap items-center gap-2"
            role="group"
            aria-label="Filter by genre"
          >
            {GENRES.map((genre) => {
              const isAll = genre === 'All';
              const selected = isAll
                ? !activeGenre
                : activeGenre.toLowerCase() === genre.toLowerCase();
              return (
                <Chip key={genre} selected={selected} onClick={() => selectGenre(genre)}>
                  {genre}
                </Chip>
              );
            })}
          </div>
        </div>

        {/* Spinning ASCII film reel */}
        <div className="hidden items-center justify-center overflow-hidden py-4 min-[900px]:flex">
          <AsciiArt variant="reel" />
        </div>
      </section>

      {/* Movies grid */}
      <section className="flex min-h-[820px] flex-col gap-5">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <DotHeading as="h2" className="text-2xl sm:text-3xl">
            IN CINEMAS THIS WEEK
          </DotHeading>
          {movies.length > 0 ? (
            <p className="font-mono text-xs text-muted">
              {movies.length} movie{movies.length === 1 ? '' : 's'}
            </p>
          ) : null}
        </div>

        {moviesQuery.isLoading ? (
          <div className="grid grid-cols-[repeat(2,minmax(150px,1fr))] gap-3 sm:grid-cols-2 sm:gap-5 lg:grid-cols-4">
            {Array.from({ length: 8 }, (_, idx) => (
              <div key={idx} className="flex flex-col gap-2.5">
                <Skeleton className="aspect-[2/3] w-full rounded-[22px] sm:aspect-[3/4]" />
                <Skeleton className="h-4 w-2/3" />
              </div>
            ))}
          </div>
        ) : moviesQuery.isError ? (
          <ErrorState
            message={moviesQuery.error.message}
            requestId={
              'requestId' in moviesQuery.error
                ? String(moviesQuery.error.requestId ?? '')
                : undefined
            }
            onRetry={() => void moviesQuery.refetch()}
          />
        ) : movies.length === 0 ? (
          <EmptyState
            title="No movies found"
            description="Try a different search term, genre, or city."
            action={
              <Chip
                selected={false}
                onClick={() => {
                  setSearchInput('');
                  setSearchParams({ city: activeCity }, { replace: true });
                }}
              >
                Clear filters
              </Chip>
            }
          />
        ) : (
          <>
            <div className="grid grid-cols-[repeat(2,minmax(150px,1fr))] gap-3 sm:grid-cols-2 sm:gap-5 lg:grid-cols-4">
              {movies.map((movie, idx) => (
                <Link
                  key={movie.id}
                  to={`/movies/${movie.id}?city=${encodeURIComponent(activeCity)}`}
                  className={[
                    'group flex min-w-0 flex-col gap-2 rounded-[22px] focus-visible:outline-2 sm:gap-2.5',
                    !animatedOnceRef.current ? 'cb-animate-rise' : '',
                  ].join(' ')}
                  style={
                    !animatedOnceRef.current
                      ? { animationDelay: `${Math.min(idx, 11) * RISE_STAGGER_MS}ms` }
                      : undefined
                  }
                >
                  <div className="transition-transform duration-200 group-hover:-translate-y-1">
                    <DotPoster
                      movieId={movie.id}
                      title={movie.title}
                      posterUrl={movie.posterUrl}
                      rating={movie.rating}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 px-0.5 text-[11px] text-muted sm:px-1 sm:text-xs">
                    <span className="min-w-0">
                      {movie.genres[0] ?? 'Movie'} · {formatRuntime(movie.runtimeMin)}
                    </span>
                    <span className="shrink-0">{movie.languages[0] ?? 'English'}</span>
                  </div>
                </Link>
              ))}
            </div>
            <div ref={sentinelRef} className="h-6" aria-hidden="true" />
            {moviesQuery.isFetchingNextPage ? (
              <div className="grid grid-cols-[repeat(2,minmax(150px,1fr))] gap-3 sm:grid-cols-2 sm:gap-5 lg:grid-cols-4">
                {Array.from({ length: 4 }, (_, idx) => (
                  <Skeleton
                    key={idx}
                    className="aspect-[2/3] w-full rounded-[22px] sm:aspect-[3/4]"
                  />
                ))}
              </div>
            ) : null}
          </>
        )}
      </section>
    </div>
  );
}
