import { timingSafeEqual } from 'node:crypto';
import {
  AdminMovieInput,
  AdminMoviePatch,
  AdminScreenInput,
  AdminScreenPatch,
  AdminShowInput,
  AdminShowPatch,
  AdminTheaterInput,
  AdminTheaterPatch,
  AdminVersionBody,
  MovieListQuery,
  MovieShowsQuery,
} from '@cinebook/contracts/catalog';
import { uuid } from '@cinebook/contracts/common';
import { requireRole, trustInternal, unauthorized, validate } from '@cinebook/http';
import type { Express, NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { createCatalogController } from '../controllers/catalog.controller.js';
import type { CatalogService } from '../services/catalog.service.js';

const idParams = z.object({ id: uuid });

function safeEqual(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function requireInternalToken(expectedToken: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!safeEqual(req.header('x-internal-token'), expectedToken)) {
      next(unauthorized('UNAUTHORIZED', 'Valid internal token required'));
      return;
    }
    next();
  };
}

export function registerCatalogRoutes(
  app: Express,
  options: { catalogService: CatalogService; internalToken: string },
): void {
  const controller = createCatalogController(options.catalogService, {
    internalToken: options.internalToken,
  });
  const adminAuth = [trustInternal(options.internalToken), requireRole('ADMIN')];

  // Public read endpoints.
  app.get('/cities', controller.listCities);
  app.get('/movies', validate({ query: MovieListQuery }), controller.listMovies);
  app.get('/movies/:id', validate({ params: idParams }), controller.getMovie);
  app.get(
    '/movies/:id/shows',
    validate({ params: idParams, query: MovieShowsQuery }),
    controller.getMovieShows,
  );
  app.get('/shows/:id', validate({ params: idParams }), controller.getShow);

  // Internal endpoints.
  app.get(
    '/internal/shows/:id',
    requireInternalToken(options.internalToken),
    validate({ params: idParams }),
    controller.getInternalShow,
  );

  // Admin read listings.
  app.get('/admin/shows', ...adminAuth, controller.listAdminShows);
  app.get('/admin/movies', ...adminAuth, controller.listAdminMovies);
  app.get('/admin/theaters', ...adminAuth, controller.listAdminTheaters);

  // Admin CRUD endpoints (optimistic locking via version).
  app.post(
    '/admin/movies',
    ...adminAuth,
    validate({ body: AdminMovieInput }),
    controller.createMovie,
  );
  app.patch(
    '/admin/movies/:id',
    ...adminAuth,
    validate({ params: idParams, body: AdminMoviePatch }),
    controller.updateMovie,
  );
  app.delete(
    '/admin/movies/:id',
    ...adminAuth,
    validate({ params: idParams, body: AdminVersionBody }),
    controller.deleteMovie,
  );

  app.post(
    '/admin/theaters',
    ...adminAuth,
    validate({ body: AdminTheaterInput }),
    controller.createTheater,
  );
  app.patch(
    '/admin/theaters/:id',
    ...adminAuth,
    validate({ params: idParams, body: AdminTheaterPatch }),
    controller.updateTheater,
  );
  app.delete(
    '/admin/theaters/:id',
    ...adminAuth,
    validate({ params: idParams, body: AdminVersionBody }),
    controller.deleteTheater,
  );

  app.post(
    '/admin/screens',
    ...adminAuth,
    validate({ body: AdminScreenInput }),
    controller.createScreen,
  );
  app.patch(
    '/admin/screens/:id',
    ...adminAuth,
    validate({ params: idParams, body: AdminScreenPatch }),
    controller.updateScreen,
  );
  app.delete(
    '/admin/screens/:id',
    ...adminAuth,
    validate({ params: idParams, body: AdminVersionBody }),
    controller.deleteScreen,
  );

  app.post('/admin/shows', ...adminAuth, validate({ body: AdminShowInput }), controller.createShow);
  app.patch(
    '/admin/shows/:id',
    ...adminAuth,
    validate({ params: idParams, body: AdminShowPatch }),
    controller.updateShow,
  );
  app.delete(
    '/admin/shows/:id',
    ...adminAuth,
    validate({ params: idParams, body: AdminVersionBody }),
    controller.cancelShow,
  );
}
