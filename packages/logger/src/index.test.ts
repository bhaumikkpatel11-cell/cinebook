import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger, getRequestId, updateRequestContext, withRequestContext } from './index.js';

function createMemoryStream() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(chunk.toString('utf8'));
      callback();
    },
  });
  return {
    stream,
    readJsonLines: () =>
      lines
        .join('')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

describe('@cinebook/logger', () => {
  it('redacts sensitive headers and fields', () => {
    const capture = createMemoryStream();
    const logger = createLogger({
      service: 'test-svc',
      level: 'info',
      destination: capture.stream,
    });

    logger.info(
      {
        req: {
          headers: {
            authorization: 'Bearer secret-jwt',
            cookie: 'refreshToken=abc',
            'x-request-id': 'req-1',
          },
        },
        password: 'top-secret-password',
        token: 'raw-token',
        refreshToken: 'raw-refresh',
        nested: {
          password: 'nested-password',
          token: 'nested-token',
          refreshToken: 'nested-refresh',
        },
      },
      'sensitive payload',
    );

    const [entry] = capture.readJsonLines();
    expect(entry).toBeDefined();
    expect(entry?.service).toBe('test-svc');

    const req = entry?.req as { headers: Record<string, string> };
    expect(req.headers.authorization).toBe('[REDACTED]');
    expect(req.headers.cookie).toBe('[REDACTED]');
    expect(req.headers['x-request-id']).toBe('req-1');

    expect(entry?.password).toBe('[REDACTED]');
    expect(entry?.token).toBe('[REDACTED]');
    expect(entry?.refreshToken).toBe('[REDACTED]');

    const nested = entry?.nested as Record<string, string>;
    expect(nested.password).toBe('[REDACTED]');
    expect(nested.token).toBe('[REDACTED]');
    expect(nested.refreshToken).toBe('[REDACTED]');
  });

  it('preserves request context across async await boundaries', async () => {
    const capture = createMemoryStream();
    const logger = createLogger({ service: 'ctx-svc', level: 'info', destination: capture.stream });

    await withRequestContext({ requestId: 'req-async-1' }, async () => {
      expect(getRequestId()).toBe('req-async-1');
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(getRequestId()).toBe('req-async-1');
      updateRequestContext({ userId: 'user-42' });
      await Promise.resolve();
      logger.info('inside async context');
    });

    expect(getRequestId()).toBeUndefined();

    const [entry] = capture.readJsonLines();
    expect(entry?.requestId).toBe('req-async-1');
    expect(entry?.userId).toBe('user-42');
  });

  it('isolates concurrent request contexts', async () => {
    const results = await Promise.all([
      withRequestContext({ requestId: 'req-a' }, async () => {
        await new Promise((resolve) => setTimeout(resolve, 15));
        return getRequestId();
      }),
      withRequestContext({ requestId: 'req-b' }, async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return getRequestId();
      }),
    ]);

    expect(results).toEqual(['req-a', 'req-b']);
  });
});
