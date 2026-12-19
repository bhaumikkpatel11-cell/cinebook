import { describe, expect, it, vi } from 'vitest';
import { checkRedis, defineScript, type RedisClient } from './index.js';

describe('@cinebook/redis unit', () => {
  it('checkRedis returns ok on PONG and fail on error', async () => {
    const okClient = { ping: vi.fn().mockResolvedValue('PONG') } as unknown as RedisClient;
    expect(await checkRedis(okClient)).toBe('ok');

    const badClient = {
      ping: vi.fn().mockRejectedValue(new Error('conn reset')),
    } as unknown as RedisClient;
    expect(await checkRedis(badClient)).toBe('fail');
  });

  it('defineScript registers a command and invokes it with arguments', async () => {
    const mockCmd = vi.fn().mockResolvedValue(1);
    const client = {
      defineCommand: vi.fn((name: string) => {
        (client as unknown as Record<string, unknown>)[name] = mockCmd;
      }),
    } as unknown as RedisClient;

    const run = defineScript<[string, string], number>(client, 'cmpDel', 'return 1', 1);
    expect(client.defineCommand).toHaveBeenCalledWith('cmpDel', {
      numberOfKeys: 1,
      lua: 'return 1',
    });

    const result = await run('seat:1:A1', 'user-1');
    expect(result).toBe(1);
    expect(mockCmd).toHaveBeenCalledWith('seat:1:A1', 'user-1');
  });
});
