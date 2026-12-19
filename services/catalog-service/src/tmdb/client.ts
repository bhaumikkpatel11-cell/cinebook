import type { TmdbMovieDetail } from './mapper.js';

export interface TmdbListResponse {
  results?: Array<{ id: number }>;
}

export interface TmdbClientOptions {
  token: string;
  region?: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 10_000);
  }
  return null;
}

export function createTmdbClient(options: TmdbClientOptions) {
  const {
    token,
    region = 'IN',
    baseUrl = 'https://api.themoviedb.org/3',
    timeoutMs = 5000,
    maxRetries = 3,
  } = options;
  const normalizedBase = baseUrl.replace(/\/+$/, '');

  async function fetchJson<T>(pathAndQuery: string): Promise<T> {
    const url = `${normalizedBase}${pathAndQuery.startsWith('/') ? '' : '/'}${pathAndQuery}`;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (response.ok) {
        return (await response.json()) as T;
      }

      const retryable = response.status === 429 || response.status >= 500;
      if (retryable && attempt < maxRetries) {
        const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
        const delayMs = retryAfterMs ?? 200 * 2 ** (attempt - 1);
        await sleep(delayMs);
        continue;
      }

      throw new Error(`TMDB request failed (${response.status}) for ${pathAndQuery}`);
    }

    throw new Error(`TMDB request exhausted retries for ${pathAndQuery}`);
  }

  return {
    getNowPlaying: (page: number) =>
      fetchJson<TmdbListResponse>(
        `/movie/now_playing?region=${encodeURIComponent(region)}&page=${page}`,
      ),
    getUpcoming: (page: number) =>
      fetchJson<TmdbListResponse>(
        `/movie/upcoming?region=${encodeURIComponent(region)}&page=${page}`,
      ),
    getMovieDetail: (movieId: number) =>
      fetchJson<TmdbMovieDetail>(`/movie/${movieId}?append_to_response=videos,release_dates`),
  };
}

export type TmdbClient = ReturnType<typeof createTmdbClient>;
