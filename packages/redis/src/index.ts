import type { Logger } from '@cinebook/logger';
import { Redis } from 'ioredis';

export type RedisClient = Redis;

export interface CreateRedisOptions {
  name: string;
  logger?: Logger;
  enableOfflineQueue?: boolean;
  commandTimeout?: number;
  maxRetriesPerRequest?: number | null;
}

export function createRedis(url: string, options: CreateRedisOptions): RedisClient {
  const { name, logger, enableOfflineQueue, commandTimeout, maxRetriesPerRequest = 3 } = options;

  const client = new Redis(url, {
    connectionName: name,
    lazyConnect: false,
    maxRetriesPerRequest,
    ...(enableOfflineQueue !== undefined ? { enableOfflineQueue } : {}),
    ...(commandTimeout !== undefined ? { commandTimeout } : {}),
    retryStrategy: (times: number) => Math.min(times * 100, 3000),
  });

  client.on('error', (err) => {
    if (logger) {
      logger.error({ err, redisConnection: name }, 'Redis client error');
    }
  });

  return client;
}

export async function checkRedis(client: RedisClient): Promise<'ok' | 'fail'> {
  try {
    const reply = await client.ping();
    return reply === 'PONG' ? 'ok' : 'fail';
  } catch {
    return 'fail';
  }
}

export function defineScript<TArgs extends Array<string | number | Buffer>, TResult = unknown>(
  client: RedisClient,
  name: string,
  lua: string,
  numKeys: number,
): (...args: TArgs) => Promise<TResult> {
  client.defineCommand(name, {
    numberOfKeys: numKeys,
    lua,
  });

  return async (...args: TArgs): Promise<TResult> => {
    // ioredis attaches custom commands dynamically by name onto the client instance.
    const fn = (client as unknown as Record<string, (...a: TArgs) => Promise<TResult>>)[name];
    if (typeof fn !== 'function') {
      throw new Error(`Redis Lua command "${name}" was not registered`);
    }
    return fn.apply(client, args);
  };
}
