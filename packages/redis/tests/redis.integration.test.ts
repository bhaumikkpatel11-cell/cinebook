import { startRedis, type StartedContainer } from '@cinebook/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkRedis, createRedis, defineScript, type RedisClient } from '../src/index.js';

const COMPARE_AND_DELETE_LUA = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0
`;

describe('@cinebook/redis integration', () => {
  let redisContainer: StartedContainer;
  let client: RedisClient;

  beforeAll(async () => {
    redisContainer = await startRedis();
    client = createRedis(redisContainer.url, { name: 'redis-integration-test' });
  });

  afterAll(async () => {
    await client?.quit();
    await redisContainer?.stop();
  });

  it('responds to ping via checkRedis', async () => {
    expect(await checkRedis(client)).toBe('ok');
  });

  it('runs an atomic compare-and-delete Lua script', async () => {
    const compareAndDelete = defineScript<[string, string], number>(
      client,
      'compareAndDelete',
      COMPARE_AND_DELETE_LUA,
      1,
    );

    const key = 'seat:show-1:F7';
    await client.set(key, 'user-owner', 'PX', 30_000);

    // Wrong owner must not delete the key.
    expect(await compareAndDelete(key, 'user-other')).toBe(0);
    expect(await client.get(key)).toBe('user-owner');

    // Correct owner deletes the key atomically.
    expect(await compareAndDelete(key, 'user-owner')).toBe(1);
    expect(await client.get(key)).toBeNull();

    // Missing key returns 0.
    expect(await compareAndDelete(key, 'user-owner')).toBe(0);
  });
});
