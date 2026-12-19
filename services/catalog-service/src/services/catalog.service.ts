import type {
  AdminMovieInput,
  AdminScreenInput,
  AdminShowInput,
  AdminTheaterInput,
  MovieListQuery,
  ShowFormat,
  ShowStatus,
} from '@cinebook/contracts/catalog';
import { isUniqueViolation } from '@cinebook/db';
import { badRequest, conflict, notFound } from '@cinebook/http';
import { uuidv7 } from 'uuidv7';
import type { CatalogCache } from '../cache/index.js';
import { computeLayoutCapacity } from '../pricing.js';
import { decodeMovieCursor, type CatalogRepository } from '../repositories/catalog.repository.js';

const ADS_BUFFER_MIN = 15;

function pgCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function mapDbError(err: unknown, entity: string): never {
  const code = pgCode(err);
  if (code === '23P01') {
    throw conflict(
      'SHOW_OVERLAP',
      'Show overlaps another scheduled show (including 20 min cleanup gap)',
    );
  }
  if (isUniqueViolation(err)) {
    throw conflict('DUPLICATE_ENTRY', `${entity} violates a unique constraint`);
  }
  if (code === '23503') {
    throw badRequest('INVALID_REFERENCE', `Referenced entity for ${entity} does not exist`);
  }
  throw err;
}

export function createCatalogService(deps: { repo: CatalogRepository; cache: CatalogCache }) {
  const { repo, cache } = deps;

  return {
    getCitiesCached() {
      return cache.getOrLoad({
        ns: 'cities',
        params: { route: 'cities' },
        loader: () => repo.listCities(),
      });
    },

    getMoviesCached(query: MovieListQuery) {
      const cursor = query.cursor ? decodeMovieCursor(query.cursor) : null;
      if (query.cursor && !cursor) {
        throw badRequest('INVALID_CURSOR', 'Invalid pagination cursor');
      }

      return cache.getOrLoad({
        ns: 'movies',
        params: {
          route: 'movies',
          city: query.city?.toLowerCase(),
          genre: query.genre,
          q: query.q,
          status: query.status,
          cursor: query.cursor,
          limit: query.limit,
        },
        loader: () => repo.listMovies(query, cursor),
      });
    },

    async getMovieByIdCached(id: string) {
      const result = await cache.getOrLoad({
        ns: 'movies',
        params: { route: 'movie', id },
        loader: async () => {
          const movie = await repo.getMovieById(id);
          if (!movie) {
            throw notFound('MOVIE_NOT_FOUND', 'Movie not found');
          }
          return movie;
        },
      });
      return result;
    },

    getMovieShowsCached(movieId: string, city: string, date: string) {
      return cache.getOrLoad({
        ns: 'shows',
        params: { route: 'movie-shows', movieId, city: city.toLowerCase(), date },
        loader: () => repo.listMovieShowsByCityAndDate(movieId, city, date),
      });
    },

    getShowByIdCached(id: string) {
      return cache.getOrLoad({
        ns: 'shows',
        params: { route: 'show', id },
        loader: async () => {
          const show = await repo.getShowById(id, false);
          if (!show) {
            throw notFound('SHOW_NOT_FOUND', 'Show not found');
          }
          return show;
        },
      });
    },

    async getInternalShowById(id: string) {
      const show = await repo.getShowById(id, true);
      if (!show) {
        throw notFound('SHOW_NOT_FOUND', 'Show not found');
      }
      return show;
    },

    // --- Admin CRUD ---
    async createMovie(input: AdminMovieInput) {
      try {
        const movie = await repo.createMovie(uuidv7(), input);
        await cache.invalidate('movies');
        return movie;
      } catch (err) {
        mapDbError(err, 'movie');
      }
    },

    async updateMovie(id: string, version: number, patch: Partial<AdminMovieInput>) {
      let result;
      try {
        result = await repo.updateMovie(id, version, patch);
      } catch (err) {
        mapDbError(err, 'movie');
      }
      if (result === 'NOT_FOUND') throw notFound('MOVIE_NOT_FOUND', 'Movie not found');
      if (result === 'VERSION_CONFLICT') {
        throw conflict(
          'VERSION_CONFLICT',
          'Movie was modified by another request; reload and retry',
        );
      }
      await Promise.all([cache.invalidate('movies'), cache.invalidate('shows')]);
      return result;
    },

    async deleteMovie(id: string, version: number) {
      const result = await repo.deleteMovie(id, version);
      if (result === 'NOT_FOUND') throw notFound('MOVIE_NOT_FOUND', 'Movie not found');
      if (result === 'VERSION_CONFLICT') {
        throw conflict(
          'VERSION_CONFLICT',
          'Movie was modified by another request; reload and retry',
        );
      }
      await Promise.all([cache.invalidate('movies'), cache.invalidate('shows')]);
    },

    async createTheater(input: AdminTheaterInput) {
      try {
        const theater = await repo.createTheater(uuidv7(), input);
        await Promise.all([cache.invalidate('theaters'), cache.invalidate('shows')]);
        return theater;
      } catch (err) {
        mapDbError(err, 'theater');
      }
    },

    async updateTheater(id: string, version: number, patch: Partial<AdminTheaterInput>) {
      let result;
      try {
        result = await repo.updateTheater(id, version, patch);
      } catch (err) {
        mapDbError(err, 'theater');
      }
      if (result === 'NOT_FOUND') throw notFound('THEATER_NOT_FOUND', 'Theater not found');
      if (result === 'VERSION_CONFLICT') {
        throw conflict('VERSION_CONFLICT', 'Theater was modified by another request');
      }
      await Promise.all([cache.invalidate('theaters'), cache.invalidate('shows')]);
      return result;
    },

    async deleteTheater(id: string, version: number) {
      const result = await repo.deleteTheater(id, version);
      if (result === 'NOT_FOUND') throw notFound('THEATER_NOT_FOUND', 'Theater not found');
      if (result === 'VERSION_CONFLICT') {
        throw conflict('VERSION_CONFLICT', 'Theater was modified by another request');
      }
      await Promise.all([cache.invalidate('theaters'), cache.invalidate('shows')]);
    },

    async createScreen(input: AdminScreenInput) {
      const capacity = computeLayoutCapacity(input.layout);
      try {
        const screen = await repo.createScreen(uuidv7(), input, capacity);
        await Promise.all([cache.invalidate('theaters'), cache.invalidate('shows')]);
        return screen;
      } catch (err) {
        mapDbError(err, 'screen');
      }
    },

    async updateScreen(id: string, version: number, patch: Partial<AdminScreenInput>) {
      const capacity = patch.layout ? computeLayoutCapacity(patch.layout) : undefined;
      let result;
      try {
        result = await repo.updateScreen(id, version, { ...patch, capacity });
      } catch (err) {
        mapDbError(err, 'screen');
      }
      if (result === 'NOT_FOUND') throw notFound('SCREEN_NOT_FOUND', 'Screen not found');
      if (result === 'VERSION_CONFLICT') {
        throw conflict('VERSION_CONFLICT', 'Screen was modified by another request');
      }
      await Promise.all([cache.invalidate('theaters'), cache.invalidate('shows')]);
      return result;
    },

    async deleteScreen(id: string, version: number) {
      const result = await repo.deleteScreen(id, version);
      if (result === 'NOT_FOUND') throw notFound('SCREEN_NOT_FOUND', 'Screen not found');
      if (result === 'VERSION_CONFLICT') {
        throw conflict('VERSION_CONFLICT', 'Screen was modified by another request');
      }
      await Promise.all([cache.invalidate('theaters'), cache.invalidate('shows')]);
    },

    async createShow(input: AdminShowInput) {
      const runtimeMin = await repo.getMovieRuntime(input.movieId);
      if (runtimeMin === null) {
        throw notFound('MOVIE_NOT_FOUND', 'Movie not found');
      }
      const startsAt = new Date(input.startsAt);
      const endsAt = new Date(startsAt.getTime() + (runtimeMin + ADS_BUFFER_MIN) * 60 * 1000);

      try {
        const show = await repo.createShow(uuidv7(), input, endsAt);
        await Promise.all([cache.invalidate('shows'), cache.invalidate('movies')]);
        return show;
      } catch (err) {
        mapDbError(err, 'show');
      }
    },

    async updateShow(
      id: string,
      version: number,
      patch: Partial<AdminShowInput> & { status?: ShowStatus },
    ) {
      const current = await repo.getShowRaw(id);
      if (!current) {
        throw notFound('SHOW_NOT_FOUND', 'Show not found');
      }

      const nextMovieId = patch.movieId ?? current.movie_id;
      const nextStartsAt = patch.startsAt ? new Date(patch.startsAt) : current.starts_at;
      let nextEndsAt = current.ends_at;

      if (patch.movieId !== undefined || patch.startsAt !== undefined) {
        const runtimeMin = await repo.getMovieRuntime(nextMovieId);
        if (runtimeMin === null) {
          throw notFound('MOVIE_NOT_FOUND', 'Movie not found');
        }
        nextEndsAt = new Date(nextStartsAt.getTime() + (runtimeMin + ADS_BUFFER_MIN) * 60 * 1000);
      }

      let result;
      try {
        result = await repo.updateShow(id, version, {
          movieId: patch.movieId,
          screenId: patch.screenId,
          startsAt: patch.startsAt ? nextStartsAt : undefined,
          endsAt:
            patch.movieId !== undefined || patch.startsAt !== undefined ? nextEndsAt : undefined,
          format: patch.format as ShowFormat | undefined,
          language: patch.language,
          status: patch.status,
        });
      } catch (err) {
        mapDbError(err, 'show');
      }

      if (result === 'NOT_FOUND') throw notFound('SHOW_NOT_FOUND', 'Show not found');
      if (result === 'VERSION_CONFLICT') {
        throw conflict(
          'VERSION_CONFLICT',
          'Show was modified by another request; reload and retry',
        );
      }
      await Promise.all([cache.invalidate('shows'), cache.invalidate('movies')]);
      return result;
    },

    async cancelShow(id: string, version: number) {
      const result = await repo.cancelShow(id, version);
      if (result === 'NOT_FOUND') throw notFound('SHOW_NOT_FOUND', 'Show not found');
      if (result === 'VERSION_CONFLICT') {
        throw conflict(
          'VERSION_CONFLICT',
          'Show was modified by another request; reload and retry',
        );
      }
      await Promise.all([cache.invalidate('shows'), cache.invalidate('movies')]);
      return result;
    },
  };
}

export type CatalogService = ReturnType<typeof createCatalogService>;
