import { createHash } from 'node:crypto';
import type { Logger } from '@cinebook/logger';
import { defineScript, type RedisClient } from '@cinebook/redis';
import { uuidv7 } from 'uuidv7';

export type CacheNamespace = 'cities' | 'movies' | 'shows' | 'theaters';

export const CACHE_CONTROL_HEADER = 'public, max-age=60, stale-while-revalidate=300';

const COMPARE_AND_DELETE_LUA = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0
`;

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined && v !== null && v !== '') {
        sorted[key] = canonicalize(v);
      }
    }
    return sorted;
  }
  return value;
}

export function normalizeQueryParams(params: Record<string, unknown>): string {
  return JSON.stringify(canonicalize(params));
}

export function buildCacheKey(
  ns: CacheNamespace,
  nsVersion: number,
  params: Record<string, unknown>,
): string {
  const normalized = normalizeQueryParams(params);
  const hash = createHash('sha1').update(normalized, 'utf8').digest('hex');
  return `cache:v1:${ns}:${nsVersion}:${hash}`;
}

export function computeWeakEtag(serializedJson: string): string {
  const hash = createHash('sha1').update(serializedJson, 'utf8').digest('hex').slice(0, 20);
  return `W/"${hash}"`;
}

export function applyJitterTtl(baseTtlSec: number): number {
  const factor = 0.9 + Math.random() * 0.2;
  return Math.max(1, Math.round(baseTtlSec * factor));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface CacheResult<T> {
  data: T;
  serialized: string;
  etag: string;
  cacheStatus: 'HIT' | 'MISS';
}

export interface CatalogCache {
  getOrLoad: <T>(options: {
    ns: CacheNamespace;
    params: Record<string, unknown>;
    loader: () => Promise<T>;
  }) => Promise<CacheResult<T>>;
  invalidate: (ns: CacheNamespace) => Promise<void>;
  acquireLock: (key: string, ttlSec: number) => Promise<string | null>;
  releaseLock: (key: string, token: string) => Promise<void>;
}

export function createCatalogCache(options: {
  redis: RedisClient;
  logger: Logger;
  ttlSec: number;
  lockPollMs?: number;
  lockWaitMaxMs?: number;
}): CatalogCache {
  const { redis, logger, ttlSec, lockPollMs = 50, lockWaitMaxMs = 1000 } = options;
  const compareAndDelete = defineScript<[string, string], number>(
    redis,
    'catalogCompareAndDelete',
    COMPARE_AND_DELETE_LUA,
    1,
  );

  async function readNamespaceVersion(ns: CacheNamespace): Promise<number> {
    const raw = await redis.get(`cache:ns:${ns}`);
    if (!raw) return 1;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
  }

  async function getOrLoad<T>(params: {
    ns: CacheNamespace;
    params: Record<string, unknown>;
    loader: () => Promise<T>;
  }): Promise<CacheResult<T>> {
    const { ns, loader } = params;
    let cacheKey: string | null = null;

    try {
      const version = await readNamespaceVersion(ns);
      cacheKey = buildCacheKey(ns, version, params.params);

      const cached = await redis.get(cacheKey);
      if (cached !== null) {
        return {
          data: JSON.parse(cached) as T,
          serialized: cached,
          etag: computeWeakEtag(cached),
          cacheStatus: 'HIT',
        };
      }

      const lockKey = `lock:${cacheKey}`;
      const lockToken = uuidv7();
      const acquired = await redis.set(lockKey, lockToken, 'PX', 3000, 'NX');

      if (acquired === 'OK') {
        try {
          const fresh = await loader();
          const serialized = JSON.stringify(fresh);
          try {
            await redis.set(cacheKey, serialized, 'EX', applyJitterTtl(ttlSec));
          } catch (writeErr) {
            logger.warn({ err: writeErr, cacheKey }, 'Failed to populate catalog cache');
          }
          return {
            data: fresh,
            serialized,
            etag: computeWeakEtag(serialized),
            cacheStatus: 'MISS',
          };
        } finally {
          try {
            await compareAndDelete(lockKey, lockToken);
          } catch {
            // Lock expires via PX 3000 if Redis disappears mid-request.
          }
        }
      }

      // Single-flight follower: poll cache briefly before falling back to DB.
      const deadline = Date.now() + lockWaitMaxMs;
      while (Date.now() < deadline) {
        await sleep(lockPollMs);
        const populated = await redis.get(cacheKey);
        if (populated !== null) {
          return {
            data: JSON.parse(populated) as T,
            serialized: populated,
            etag: computeWeakEtag(populated),
            cacheStatus: 'HIT',
          };
        }
      }
    } catch (err) {
      logger.warn({ err, ns, cacheKey }, 'Catalog cache unavailable; serving from Postgres');
    }

    const fresh = await loader();
    const serialized = JSON.stringify(fresh);
    return {
      data: fresh,
      serialized,
      etag: computeWeakEtag(serialized),
      cacheStatus: 'MISS',
    };
  }

  async function invalidate(ns: CacheNamespace): Promise<void> {
    try {
      await redis.incr(`cache:ns:${ns}`);
    } catch (err) {
      logger.warn({ err, ns }, 'Failed to increment cache namespace version');
    }
  }

  async function acquireLock(key: string, ttlSecArg: number): Promise<string | null> {
    const token = uuidv7();
    try {
      const ok = await redis.set(key, token, 'EX', ttlSecArg, 'NX');
      return ok === 'OK' ? token : null;
    } catch (err) {
      logger.warn({ err, key }, 'Failed to acquire Redis lock');
      return null;
    }
  }

  async function releaseLock(key: string, token: string): Promise<void> {
    try {
      await compareAndDelete(key, token);
    } catch (err) {
      logger.warn({ err, key }, 'Failed to release Redis lock');
    }
  }

  return { getOrLoad, invalidate, acquireLock, releaseLock };
}
