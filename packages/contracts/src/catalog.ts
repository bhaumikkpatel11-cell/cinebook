import { z } from 'zod';
import { isoDateTime, paise, uuid } from './common.js';

export const MovieStatus = z.enum(['NOW_SHOWING', 'UPCOMING', 'ARCHIVED']);
export type MovieStatus = z.infer<typeof MovieStatus>;

export const MovieSource = z.enum(['TMDB', 'FALLBACK', 'ADMIN']);
export type MovieSource = z.infer<typeof MovieSource>;

export const ShowFormat = z.enum(['2D', '3D', 'IMAX', '4DX']);
export type ShowFormat = z.infer<typeof ShowFormat>;

export const ShowStatus = z.enum(['SCHEDULED', 'CANCELLED']);
export type ShowStatus = z.infer<typeof ShowStatus>;

export const Tier = z.object({
  name: z.string().trim().min(1).max(40),
  rows: z.array(z.string().trim().min(1).max(4)).min(1),
  price: paise,
});
export type Tier = z.infer<typeof Tier>;

export const PricedTier = z.object({
  name: z.string().min(1),
  rows: z.array(z.string().min(1)).min(1),
  pricePaise: paise,
});
export type PricedTier = z.infer<typeof PricedTier>;

const SEAT_CODE_RE = /^([A-Z]+)(\d+)$/;

export const ScreenLayout = z
  .object({
    rows: z.array(z.string().regex(/^[A-Z]+$/, 'Row labels must be uppercase letters')).min(1),
    seatsPerRow: z.number().int().min(1).max(50),
    aisleAfter: z.array(z.number().int()).default([]),
    tiers: z.array(Tier).min(1),
    blocked: z.array(z.string().trim().min(1)).default([]),
  })
  .superRefine((layout, ctx) => {
    const rowSet = new Set<string>();
    for (let i = 0; i < layout.rows.length; i++) {
      const row = layout.rows[i]!;
      if (rowSet.has(row)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['rows', i],
          message: `Duplicate row label "${row}"`,
        });
      }
      rowSet.add(row);
    }

    for (let i = 0; i < layout.aisleAfter.length; i++) {
      const aisle = layout.aisleAfter[i]!;
      if (aisle < 1 || aisle >= layout.seatsPerRow) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['aisleAfter', i],
          message: `Aisle position ${aisle} must be between 1 and ${layout.seatsPerRow - 1}`,
        });
      }
    }

    const rowTierCount = new Map<string, number>();
    for (const row of layout.rows) {
      rowTierCount.set(row, 0);
    }

    for (let t = 0; t < layout.tiers.length; t++) {
      const tier = layout.tiers[t]!;
      for (let r = 0; r < tier.rows.length; r++) {
        const row = tier.rows[r]!;
        if (!rowSet.has(row)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['tiers', t, 'rows', r],
            message: `Tier "${tier.name}" references unknown row "${row}"`,
          });
        } else {
          rowTierCount.set(row, (rowTierCount.get(row) ?? 0) + 1);
        }
      }
    }

    for (const [row, count] of rowTierCount.entries()) {
      if (count !== 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['tiers'],
          message:
            count === 0
              ? `Row "${row}" is not assigned to any tier`
              : `Row "${row}" is assigned to multiple tiers (${count})`,
        });
      }
    }

    for (let i = 0; i < layout.blocked.length; i++) {
      const code = layout.blocked[i]!;
      const match = SEAT_CODE_RE.exec(code);
      if (!match) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['blocked', i],
          message: `Invalid seat code "${code}"`,
        });
        continue;
      }
      const row = match[1]!;
      const seatNum = Number(match[2]);
      if (!rowSet.has(row) || seatNum < 1 || seatNum > layout.seatsPerRow) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['blocked', i],
          message: `Blocked seat "${code}" does not exist in screen layout`,
        });
      }
    }
  });
export type ScreenLayout = z.infer<typeof ScreenLayout>;

export const City = z.object({
  id: uuid,
  slug: z.string(),
  name: z.string(),
  state: z.string(),
});
export type City = z.infer<typeof City>;

export const MovieSummary = z.object({
  id: uuid,
  tmdbId: z.number().int().nullable(),
  title: z.string(),
  runtimeMin: z.number().int(),
  releaseDate: z.string().nullable(),
  certification: z.string().nullable(),
  languages: z.array(z.string()),
  genres: z.array(z.string()),
  posterUrl: z.string().nullable(),
  rating: z.number().nullable(),
  popularity: z.number(),
  status: MovieStatus,
  source: MovieSource,
});
export type MovieSummary = z.infer<typeof MovieSummary>;

export const MovieDetail = MovieSummary.extend({
  overview: z.string().nullable(),
  backdropUrl: z.string().nullable(),
  trailerYoutubeKey: z.string().nullable(),
  version: z.number().int().positive(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
});
export type MovieDetail = z.infer<typeof MovieDetail>;

export const MovieListQuery = z.object({
  city: z.string().trim().min(1).optional(),
  genre: z.string().trim().min(1).optional(),
  q: z.string().trim().min(1).max(100).optional(),
  status: MovieStatus.default('NOW_SHOWING'),
  cursor: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type MovieListQuery = z.infer<typeof MovieListQuery>;

export const MovieShowsQuery = z.object({
  city: z.string().trim().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD'),
});
export type MovieShowsQuery = z.infer<typeof MovieShowsQuery>;

export const TheaterShowSlot = z.object({
  id: uuid,
  startsAt: isoDateTime,
  format: ShowFormat,
  language: z.string(),
  screenName: z.string(),
});
export type TheaterShowSlot = z.infer<typeof TheaterShowSlot>;

export const TheaterShows = z.object({
  theater: z.object({
    id: uuid,
    name: z.string(),
    address: z.string(),
    amenities: z.array(z.string()),
  }),
  shows: z.array(TheaterShowSlot),
});
export type TheaterShows = z.infer<typeof TheaterShows>;

export const ShowDetail = z.object({
  id: uuid,
  startsAt: isoDateTime,
  endsAt: isoDateTime,
  format: ShowFormat,
  language: z.string(),
  version: z.number().int().positive(),
  movie: z.object({
    id: uuid,
    title: z.string(),
    runtimeMin: z.number().int(),
    certification: z.string().nullable(),
    posterUrl: z.string().nullable(),
  }),
  theater: z.object({
    id: uuid,
    name: z.string(),
    address: z.string(),
    citySlug: z.string(),
    cityName: z.string(),
  }),
  screen: z.object({
    id: uuid,
    name: z.string(),
    capacity: z.number().int().positive(),
    layout: ScreenLayout,
  }),
  tiers: z.array(PricedTier),
});
export type ShowDetail = z.infer<typeof ShowDetail>;

export const InternalShowDetail = ShowDetail.extend({
  status: ShowStatus,
  layoutVersion: z.number().int().positive(),
});
export type InternalShowDetail = z.infer<typeof InternalShowDetail>;

export const AdminVersionBody = z.object({
  version: z.number().int().positive(),
});

export const AdminMovieInput = z.object({
  tmdbId: z.number().int().positive().nullable().optional(),
  title: z.string().trim().min(1).max(200),
  overview: z.string().trim().max(4000).nullable().optional(),
  runtimeMin: z.number().int().min(30).max(300),
  releaseDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  certification: z.string().trim().max(20).nullable().optional(),
  languages: z.array(z.string().trim().min(1)).default([]),
  genres: z.array(z.string().trim().min(1)).default([]),
  posterPath: z.string().trim().nullable().optional(),
  backdropPath: z.string().trim().nullable().optional(),
  rating: z.number().min(0).max(10).nullable().optional(),
  popularity: z.number().nonnegative().default(0),
  trailerYoutubeKey: z.string().trim().nullable().optional(),
  status: MovieStatus.default('NOW_SHOWING'),
});
export type AdminMovieInput = z.infer<typeof AdminMovieInput>;

export const AdminMoviePatch = AdminMovieInput.partial().extend({
  version: z.number().int().positive(),
});

export const AdminTheaterInput = z.object({
  cityId: uuid,
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+$/),
  name: z.string().trim().min(1).max(160),
  address: z.string().trim().min(1).max(300),
  amenities: z.array(z.string().trim().min(1)).default([]),
});
export type AdminTheaterInput = z.infer<typeof AdminTheaterInput>;

export const AdminTheaterPatch = AdminTheaterInput.partial().extend({
  version: z.number().int().positive(),
});

export const AdminScreenInput = z.object({
  theaterId: uuid,
  name: z.string().trim().min(1).max(80),
  layout: ScreenLayout,
});
export type AdminScreenInput = z.infer<typeof AdminScreenInput>;

export const AdminScreenPatch = AdminScreenInput.partial().extend({
  version: z.number().int().positive(),
});

export const AdminShowInput = z.object({
  movieId: uuid,
  screenId: uuid,
  startsAt: isoDateTime,
  format: ShowFormat,
  language: z.string().trim().min(1).max(40),
});
export type AdminShowInput = z.infer<typeof AdminShowInput>;

export const AdminShowPatch = AdminShowInput.partial().extend({
  status: ShowStatus.optional(),
  version: z.number().int().positive(),
});
