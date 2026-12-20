import { z } from 'zod';

export const AdminBookingStatsSchema = z.object({
  bookingsToday: z.number(),
  ticketsToday: z.number(),
  activeHolds: z.number(),
  holdsOk: z.number(),
  holdConflicts: z.number(),
  redisConflicts: z.number(),
  dbConflicts: z.number(),
  redisBypassed: z.number(),
  idemReplays: z.number(),
  expiredToday: z.number(),
  outboxLagMs: z.number(),
});
export type AdminBookingStats = z.infer<typeof AdminBookingStatsSchema>;

export const AdminPaymentStatsSchema = z.object({
  revenueTodayPaise: z.number(),
  refundsTodayPaise: z.number(),
  paymentsToday: z.object({
    succeeded: z.number(),
    failed: z.number(),
    refunded: z.number(),
  }),
  reconciled: z.object({
    rule1: z.number(),
    rule2: z.number(),
    rule3: z.number(),
  }),
  anomalies: z.number(),
});
export type AdminPaymentStats = z.infer<typeof AdminPaymentStatsSchema>;

export const AdminConflictsSchema = z.object({
  minutes: z.number(),
  peak: z.number(),
  buckets: z.array(
    z.object({
      epochMinute: z.number(),
      label: z.string(),
      count: z.number(),
    }),
  ),
});
export type AdminConflicts = z.infer<typeof AdminConflictsSchema>;

export const ReplicaHealthSchema = z.object({
  url: z.string(),
  status: z.enum(['ok', 'fail']),
  latencyMs: z.number(),
});

export const ServiceHealthSchema = z.object({
  status: z.enum(['ok', 'fail']),
  latencyMs: z.number(),
  replicas: z.array(ReplicaHealthSchema).optional(),
});

export const AdminHealthSchema = z.record(z.string(), ServiceHealthSchema);
export type AdminHealth = z.infer<typeof AdminHealthSchema>;

export const AdminStreamsSchema = z.object({
  streams: z.array(
    z.object({
      name: z.string(),
      length: z.number(),
      groups: z.array(
        z.object({
          name: z.string(),
          consumers: z.number(),
          pending: z.number(),
          lag: z.number(),
        }),
      ),
    }),
  ),
  dlqLength: z.number(),
  dlqEntries: z.array(
    z.object({
      id: z.string(),
      stream: z.string(),
      group: z.string(),
      error: z.string(),
      eventType: z.string(),
      occurredAt: z.string().nullable(),
    }),
  ),
});
export type AdminStreams = z.infer<typeof AdminStreamsSchema>;

export const AdminShowItemSchema = z.object({
  id: z.string(),
  startsAt: z.string(),
  endsAt: z.string(),
  format: z.string(),
  language: z.string(),
  status: z.string(),
  version: z.number(),
  movieId: z.string(),
  movieTitle: z.string(),
  theaterId: z.string(),
  theaterName: z.string(),
  cityName: z.string(),
  screenId: z.string(),
  screenName: z.string(),
  screenCapacity: z.number(),
});
export type AdminShowItem = z.infer<typeof AdminShowItemSchema>;

export const AdminShowsListSchema = z.object({
  items: z.array(AdminShowItemSchema),
  nextCursor: z.string().nullable(),
});

export const AdminShowStatsMapSchema = z.record(
  z.string(),
  z.object({
    sold: z.number(),
    held: z.number(),
    revenuePaise: z.number(),
  }),
);

export const AdminMovieItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  overview: z.string().nullable(),
  runtimeMin: z.number(),
  status: z.enum(['NOW_SHOWING', 'COMING_SOON', 'ARCHIVED']),
  genres: z.array(z.string()),
  languages: z.array(z.string()),
  version: z.number(),
});
export type AdminMovieItem = z.infer<typeof AdminMovieItemSchema>;

export const AdminMoviesListSchema = z.object({
  items: z.array(AdminMovieItemSchema),
  nextCursor: z.string().nullable(),
});

export const AdminScreenSchema = z.object({
  id: z.string(),
  name: z.string(),
  capacity: z.number(),
  version: z.number(),
  layout: z.object({
    rows: z.array(z.string()),
    seatsPerRow: z.number(),
    aisleAfter: z.array(z.number()).optional(),
    blocked: z.array(z.string()).optional(),
    tiers: z.array(
      z.object({
        name: z.string(),
        rows: z.array(z.string()),
        price: z.number(),
      }),
    ),
  }),
});

export const AdminTheaterSchema = z.object({
  id: z.string(),
  cityId: z.string(),
  cityName: z.string(),
  citySlug: z.string(),
  slug: z.string(),
  name: z.string(),
  address: z.string(),
  amenities: z.array(z.string()),
  version: z.number(),
  screens: z.array(AdminScreenSchema),
});
export type AdminTheaterItem = z.infer<typeof AdminTheaterSchema>;

export const AdminTheatersListSchema = z.object({
  items: z.array(AdminTheaterSchema),
});

export const AdminBookingRowSchema = z.object({
  id: z.string(),
  showId: z.string(),
  status: z.enum(['PENDING', 'CONFIRMED', 'FAILED', 'EXPIRED', 'CANCELLED']),
  totalPaise: z.number(),
  seats: z.array(z.string()),
  paymentId: z.string().nullable(),
  closeReason: z.string().nullable(),
  expiresAt: z.string(),
  showStartsAt: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AdminBookingRow = z.infer<typeof AdminBookingRowSchema>;

export const AdminBookingsListSchema = z.object({
  items: z.array(AdminBookingRowSchema),
  nextCursor: z.string().nullable(),
});

export function formatCompactRupees(paise: number): string {
  const rupees = Math.round(paise / 100);
  if (rupees >= 10_000_000) return `₹${(rupees / 10_000_000).toFixed(1)}Cr`;
  if (rupees >= 100_000) return `₹${(rupees / 100_000).toFixed(1)}L`;
  return `₹${rupees.toLocaleString('en-IN')}`;
}

export function getTodayIstDateInput(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}
