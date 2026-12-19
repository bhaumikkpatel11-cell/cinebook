export interface TmdbVideo {
  site?: string;
  type?: string;
  key?: string;
  official?: boolean;
}

export interface TmdbReleaseDatesEntry {
  iso_3166_1?: string;
  release_dates?: Array<{ certification?: string }>;
}

export interface TmdbMovieDetail {
  id: number;
  title?: string;
  overview?: string;
  runtime?: number | null;
  release_date?: string;
  spoken_languages?: Array<{ english_name?: string; name?: string }>;
  original_language?: string;
  genres?: Array<{ name?: string }>;
  poster_path?: string | null;
  backdrop_path?: string | null;
  vote_average?: number;
  popularity?: number;
  videos?: { results?: TmdbVideo[] };
  release_dates?: { results?: TmdbReleaseDatesEntry[] };
}

export interface MappedTmdbMovie {
  tmdbId: number;
  title: string;
  overview: string | null;
  runtimeMin: number;
  releaseDate: string | null;
  certification: string | null;
  languages: string[];
  genres: string[];
  posterPath: string | null;
  backdropPath: string | null;
  rating: number | null;
  popularity: number;
  trailerYoutubeKey: string | null;
  status: 'NOW_SHOWING' | 'UPCOMING';
}

export function extractCertification(
  releaseDates: TmdbMovieDetail['release_dates'],
  region = 'IN',
): string | null {
  const results = releaseDates?.results ?? [];
  const regional = results.find(
    (entry) => entry.iso_3166_1?.toUpperCase() === region.toUpperCase(),
  );
  const cert = regional?.release_dates?.find((item) => item.certification?.trim())?.certification;
  return cert?.trim() || null;
}

export function extractTrailerKey(videos: TmdbMovieDetail['videos']): string | null {
  const results = videos?.results ?? [];
  const official = results.find(
    (v) => v.site === 'YouTube' && v.type === 'Trailer' && v.official && v.key,
  );
  if (official?.key) return official.key;
  const fallback = results.find((v) => v.site === 'YouTube' && v.type === 'Trailer' && v.key);
  return fallback?.key ?? null;
}

export function mapTmdbMovie(
  detail: TmdbMovieDetail,
  status: 'NOW_SHOWING' | 'UPCOMING',
  region = 'IN',
): MappedTmdbMovie | null {
  const runtime = detail.runtime;
  if (!runtime || runtime < 30 || runtime > 300) {
    return null;
  }

  const title = detail.title?.trim();
  if (!title) {
    return null;
  }

  const spokenLanguages = (detail.spoken_languages ?? [])
    .map((l) => l.english_name?.trim() || l.name?.trim())
    .filter((l): l is string => Boolean(l));

  const languages =
    spokenLanguages.length > 0
      ? Array.from(new Set(spokenLanguages))
      : detail.original_language
        ? [detail.original_language.toUpperCase()]
        : ['English'];

  const genres = (detail.genres ?? [])
    .map((g) => g.name?.trim())
    .filter((g): g is string => Boolean(g));

  const releaseDate =
    detail.release_date && /^\d{4}-\d{2}-\d{2}$/.test(detail.release_date)
      ? detail.release_date
      : null;

  const rating =
    typeof detail.vote_average === 'number' && Number.isFinite(detail.vote_average)
      ? Math.round(detail.vote_average * 10) / 10
      : null;

  return {
    tmdbId: detail.id,
    title,
    overview: detail.overview?.trim() || null,
    runtimeMin: Math.round(runtime),
    releaseDate,
    certification: extractCertification(detail.release_dates, region),
    languages,
    genres,
    posterPath: detail.poster_path ?? null,
    backdropPath: detail.backdrop_path ?? null,
    rating,
    popularity: typeof detail.popularity === 'number' ? detail.popularity : 0,
    trailerYoutubeKey: extractTrailerKey(detail.videos),
    status,
  };
}
