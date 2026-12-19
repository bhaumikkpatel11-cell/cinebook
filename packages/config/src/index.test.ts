import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { loadConfig, logLevel, nodeEnv, port, postgresUrl, redisUrl, secret } from './index.js';

const testSchema = z.object({
  NODE_ENV: nodeEnv,
  LOG_LEVEL: logLevel,
  PORT: port.default(4001),
  DATABASE_URL: postgresUrl,
  REDIS_URL: redisUrl,
  INTERNAL_TOKEN: secret(16),
});

describe('loadConfig', () => {
  it('parses a valid env, applies defaults, and returns a frozen object', () => {
    const cfg = loadConfig(testSchema, {
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/cinebook_auth',
      REDIS_URL: 'redis://localhost:6379',
      INTERNAL_TOKEN: 'super-secret-token-1234',
    });

    expect(cfg).toEqual({
      NODE_ENV: 'development',
      LOG_LEVEL: 'info',
      PORT: 4001,
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/cinebook_auth',
      REDIS_URL: 'redis://localhost:6379',
      INTERNAL_TOKEN: 'super-secret-token-1234',
    });
    expect(Object.isFrozen(cfg)).toBe(true);
  });

  it('coerces PORT from string to number', () => {
    const cfg = loadConfig(testSchema, {
      PORT: '8080',
      DATABASE_URL: 'postgres://user:pass@localhost:5432/db',
      REDIS_URL: 'rediss://cache.example.com:6380',
      INTERNAL_TOKEN: 'another-valid-secret-value',
    });

    expect(cfg.PORT).toBe(8080);
  });

  it('lists every missing or invalid key in a single error', () => {
    let message = '';
    try {
      loadConfig(testSchema, {
        PORT: '99999',
        NODE_ENV: 'staging',
      });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }

    expect(message).toContain('Invalid environment configuration:');
    expect(message).toContain('PORT:');
    expect(message).toContain('NODE_ENV:');
    expect(message).toContain('DATABASE_URL: is required');
    expect(message).toContain('REDIS_URL: is required');
    expect(message).toContain('INTERNAL_TOKEN: is required');
  });

  it('never leaks secret or invalid raw values in error messages', () => {
    const shortSecret = 'my-leaky-secret';
    const badEnum = 'not-an-env-value-xyz';
    let message = '';

    try {
      loadConfig(testSchema, {
        NODE_ENV: badEnum,
        DATABASE_URL: 'mysql://secret-db-pass@host/db',
        REDIS_URL: 'http://secret-redis-pass@host/0',
        INTERNAL_TOKEN: shortSecret,
      });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }

    expect(message).toContain('INTERNAL_TOKEN:');
    expect(message).not.toContain(shortSecret);
    expect(message).not.toContain(badEnum);
    expect(message).not.toContain('secret-db-pass');
    expect(message).not.toContain('secret-redis-pass');
  });
});
