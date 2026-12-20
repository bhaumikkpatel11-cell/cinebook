import type {
  AdminMovieInput,
  AdminScreenInput,
  AdminShowInput,
  AdminTheaterInput,
  MovieListQuery,
  MovieShowsQuery,
} from '@cinebook/contracts/catalog';
import { conflict, httpClient, unavailable } from '@cinebook/http';
import type { Request, Response } from 'express';
import { CACHE_CONTROL_HEADER, type CacheResult } from '../cache/index.js';
import { getActiveCatalogRepository } from '../repositories/catalog.repository.js';
import type { CatalogService } from '../services/catalog.service.js';

function sendCached<T>(req: Request, res: Response, result: CacheResult<T>): void {
  res.setHeader('X-Cache', result.cacheStatus);
  res.setHeader('ETag', result.etag);
  res.setHeader('Cache-Control', CACHE_CONTROL_HEADER);

  if (req.header('if-none-match') === result.etag) {
    res.status(304).end();
    return;
  }

  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.status(200).send(result.serialized);
}

export function createCatalogController(
  service: CatalogService,
  options?: { internalToken?: string; bookingUrl?: string },
) {
  const internalToken = options?.internalToken ?? process.env.INTERNAL_TOKEN ?? '';
  const bookingUrl = options?.bookingUrl ?? process.env.BOOKING_URL;
  const bookingClient = bookingUrl
    ? httpClient({ baseUrl: bookingUrl, internalToken, timeoutMs: 1500, maxRetries: 1 })
    : null;

  return {
    async listCities(req: Request, res: Response) {
      sendCached(req, res, await service.getCitiesCached());
    },

    async listMovies(req: Request, res: Response) {
      const query = res.locals.query as MovieListQuery;
      sendCached(req, res, await service.getMoviesCached(query));
    },

    async getMovie(req: Request, res: Response) {
      const { id } = req.params as { id: string };
      sendCached(req, res, await service.getMovieByIdCached(id));
    },

    async getMovieShows(req: Request, res: Response) {
      const { id } = req.params as { id: string };
      const query = res.locals.query as MovieShowsQuery;
      sendCached(req, res, await service.getMovieShowsCached(id, query.city, query.date));
    },

    async getShow(req: Request, res: Response) {
      const { id } = req.params as { id: string };
      sendCached(req, res, await service.getShowByIdCached(id));
    },

    async getInternalShow(req: Request, res: Response) {
      const { id } = req.params as { id: string };
      const show = await service.getInternalShowById(id);
      res.status(200).json(show);
    },

    // --- Admin handlers ---
    async createMovie(req: Request, res: Response) {
      const movie = await service.createMovie(req.body as AdminMovieInput);
      res.status(201).json(movie);
    },
    async updateMovie(req: Request, res: Response) {
      const { id } = req.params as { id: string };
      const { version, ...patch } = req.body as Partial<AdminMovieInput> & { version: number };
      const movie = await service.updateMovie(id, version, patch);
      res.status(200).json(movie);
    },
    async deleteMovie(req: Request, res: Response) {
      const { id } = req.params as { id: string };
      const { version } = req.body as { version: number };
      await service.deleteMovie(id, version);
      res.status(204).send();
    },

    async createTheater(req: Request, res: Response) {
      const theater = await service.createTheater(req.body as AdminTheaterInput);
      res.status(201).json(theater);
    },
    async updateTheater(req: Request, res: Response) {
      const { id } = req.params as { id: string };
      const { version, ...patch } = req.body as Partial<AdminTheaterInput> & { version: number };
      const theater = await service.updateTheater(id, version, patch);
      res.status(200).json(theater);
    },
    async deleteTheater(req: Request, res: Response) {
      const { id } = req.params as { id: string };
      const { version } = req.body as { version: number };
      await service.deleteTheater(id, version);
      res.status(204).send();
    },

    async createScreen(req: Request, res: Response) {
      const screen = await service.createScreen(req.body as AdminScreenInput);
      res.status(201).json(screen);
    },
    async updateScreen(req: Request, res: Response) {
      const { id } = req.params as { id: string };
      const { version, ...patch } = req.body as Partial<AdminScreenInput> & { version: number };
      const screen = await service.updateScreen(id, version, patch);
      res.status(200).json(screen);
    },
    async deleteScreen(req: Request, res: Response) {
      const { id } = req.params as { id: string };
      const { version } = req.body as { version: number };
      await service.deleteScreen(id, version);
      res.status(204).send();
    },

    async createShow(req: Request, res: Response) {
      const show = await service.createShow(req.body as AdminShowInput);
      res.status(201).json(show);
    },
    async updateShow(req: Request, res: Response) {
      const { id } = req.params as { id: string };
      const { version, ...patch } = req.body as Partial<AdminShowInput> & { version: number };
      const show = await service.updateShow(id, version, patch);
      res.status(200).json(show);
    },
    async cancelShow(req: Request, res: Response) {
      const { id } = req.params as { id: string };
      const { version } = req.body as { version: number };

      if (bookingClient) {
        let counts: { confirmed: number; pending: number };
        try {
          counts = await bookingClient.get<{ confirmed: number; pending: number }>(
            `/internal/shows/${encodeURIComponent(id)}/active-count`,
          );
        } catch {
          throw unavailable(
            'BOOKING_UNAVAILABLE',
            'Unable to verify active bookings for this show',
          );
        }
        if (counts.confirmed > 0 || counts.pending > 0) {
          throw conflict(
            'SHOW_HAS_BOOKINGS',
            'Cannot cancel a show that has confirmed or pending bookings (refund-on-show-cancel is out of scope).',
            counts,
          );
        }
      }

      const show = await service.cancelShow(id, version);
      res.status(200).json(show);
    },

    async listAdminShows(req: Request, res: Response) {
      const repo = getActiveCatalogRepository();
      if (!repo) throw unavailable('CATALOG_NOT_READY', 'Catalog repository is not initialized');
      const date =
        typeof req.query.date === 'string' && req.query.date ? req.query.date : undefined;
      const theaterId =
        typeof req.query.theaterId === 'string' && req.query.theaterId
          ? req.query.theaterId
          : undefined;
      const cursor =
        typeof req.query.cursor === 'string' && req.query.cursor ? req.query.cursor : undefined;
      const limitRaw = Number(req.query.limit ?? 50);
      const data = await repo.listAdminShows({
        date,
        theaterId,
        cursor,
        limit: Number.isFinite(limitRaw) ? limitRaw : 50,
      });
      res.status(200).json(data);
    },

    async listAdminMovies(req: Request, res: Response) {
      const repo = getActiveCatalogRepository();
      if (!repo) throw unavailable('CATALOG_NOT_READY', 'Catalog repository is not initialized');
      const cursor =
        typeof req.query.cursor === 'string' && req.query.cursor ? req.query.cursor : undefined;
      const limitRaw = Number(req.query.limit ?? 50);
      const data = await repo.listAdminMovies({
        cursor,
        limit: Number.isFinite(limitRaw) ? limitRaw : 50,
      });
      res.status(200).json(data);
    },

    async listAdminTheaters(_req: Request, res: Response) {
      const repo = getActiveCatalogRepository();
      if (!repo) throw unavailable('CATALOG_NOT_READY', 'Catalog repository is not initialized');
      const items = await repo.listAdminTheatersWithScreens();
      res.status(200).json({ items });
    },
  };
}
