import { InternalShowDetail } from '@cinebook/contracts/catalog';
import { AppError, httpClient } from '@cinebook/http';
import type { Logger } from '@cinebook/logger';
import type { RedisClient } from '@cinebook/redis';
import { DEMO_SHOW_ID } from '../demo/context.js';

const SHOW_INFO_TTL_SEC = 60;

function buildDemoShowDetail(): InternalShowDetail {
  const startsAt = new Date(Date.now() + 30 * 24 * 60 * 60_000);
  const endsAt = new Date(startsAt.getTime() + 150 * 60_000);
  return {
    id: DEMO_SHOW_ID,
    startsAt: startsAt.toISOString(),
    endsAt: endsAt.toISOString(),
    format: '2D',
    language: 'English',
    version: 1,
    status: 'SCHEDULED',
    layoutVersion: 1,
    movie: {
      id: '00000000-0000-4000-8000-00000000de01',
      title: 'Live Concurrency Demo',
      runtimeMin: 130,
      certification: 'U',
      posterUrl: null,
    },
    theater: {
      id: '00000000-0000-4000-8000-00000000de02',
      name: 'CineBook Demo Hall',
      address: 'Synthetic load test screen',
      citySlug: 'bengaluru',
      cityName: 'Bengaluru',
    },
    screen: {
      id: '00000000-0000-4000-8000-00000000de03',
      name: 'Demo Screen 1',
      capacity: 215,
      layout: {
        rows: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'],
        seatsPerRow: 18,
        aisleAfter: [4, 14],
        tiers: [
          { name: 'CLASSIC', rows: ['A', 'B', 'C', 'D'], price: 20000 },
          { name: 'PRIME', rows: ['E', 'F', 'G', 'H', 'I', 'J'], price: 32000 },
          { name: 'RECLINER', rows: ['K', 'L'], price: 55000 },
        ],
        blocked: ['A1'],
      },
    },
    tiers: [
      { name: 'CLASSIC', rows: ['A', 'B', 'C', 'D'], pricePaise: 20000 },
      { name: 'PRIME', rows: ['E', 'F', 'G', 'H', 'I', 'J'], pricePaise: 32000 },
      { name: 'RECLINER', rows: ['K', 'L'], pricePaise: 55000 },
    ],
  };
}

export interface CatalogClient {
  getShow(showId: string): Promise<InternalShowDetail | null>;
  getShowsBatch(showIds: string[]): Promise<Map<string, InternalShowDetail>>;
}

function showInfoKey(showId: string): string {
  return `showinfo:${showId}`;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Redis cache timeout after ${timeoutMs}ms`)),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
    promise.catch(() => undefined);
  }
}

export function createCatalogClient(options: {
  catalogUrl: string;
  internalToken: string;
  redis: RedisClient;
  logger: Logger;
  redisTimeoutMs?: number;
}): CatalogClient {
  const { catalogUrl, internalToken, redis, logger, redisTimeoutMs = 200 } = options;
  const client = httpClient({
    baseUrl: catalogUrl,
    internalToken,
    timeoutMs: 3000,
    maxRetries: 2,
  });

  const inFlight = new Map<string, Promise<InternalShowDetail | null>>();

  async function getShow(showId: string): Promise<InternalShowDetail | null> {
    if (showId === DEMO_SHOW_ID) {
      return buildDemoShowDetail();
    }
    try {
      const cached = await withTimeout(redis.get(showInfoKey(showId)), redisTimeoutMs);
      if (cached) {
        const parsed = InternalShowDetail.safeParse(JSON.parse(cached));
        if (parsed.success) return parsed.data;
      }
    } catch {
      // Redis unavailable — fall through to catalog HTTP.
    }

    const existing = inFlight.get(showId);
    if (existing) return existing;

    const promise = (async () => {
      try {
        const raw = await client.get<unknown>(`/internal/shows/${encodeURIComponent(showId)}`);
        const parsed = InternalShowDetail.parse(raw);
        try {
          await withTimeout(
            redis.set(showInfoKey(showId), JSON.stringify(parsed), 'EX', SHOW_INFO_TTL_SEC),
            redisTimeoutMs,
          );
        } catch (err) {
          logger.debug({ err, showId }, 'Skipping showinfo cache write');
        }
        return parsed;
      } catch (err) {
        if (err instanceof AppError && err.status === 404) {
          return null;
        }
        throw err;
      } finally {
        inFlight.delete(showId);
      }
    })();

    inFlight.set(showId, promise);
    return promise;
  }

  async function getShowsBatch(showIds: string[]): Promise<Map<string, InternalShowDetail>> {
    const unique = Array.from(new Set(showIds));
    const result = new Map<string, InternalShowDetail>();
    if (unique.length === 0) return result;

    let missing = unique;
    try {
      const cachedValues = await withTimeout(
        redis.mget(...unique.map(showInfoKey)),
        redisTimeoutMs,
      );
      missing = [];
      for (let i = 0; i < unique.length; i++) {
        const raw = cachedValues[i];
        const id = unique[i]!;
        if (raw) {
          const parsed = InternalShowDetail.safeParse(JSON.parse(raw));
          if (parsed.success) {
            result.set(id, parsed.data);
            continue;
          }
        }
        missing.push(id);
      }
    } catch {
      // Redis unavailable — fetch all from catalog.
    }

    if (missing.length > 0) {
      const fetched = await Promise.all(
        missing.map(async (id) => ({ id, info: await getShow(id).catch(() => null) })),
      );
      for (const entry of fetched) {
        if (entry.info) {
          result.set(entry.id, entry.info);
        }
      }
    }

    return result;
  }

  return { getShow, getShowsBatch };
}
