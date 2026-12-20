import { InternalShowDetail } from '@cinebook/contracts/catalog';
import { AppError, httpClient } from '@cinebook/http';
import type { Logger } from '@cinebook/logger';
import type { RedisClient } from '@cinebook/redis';

const SHOW_INFO_TTL_SEC = 60;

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
