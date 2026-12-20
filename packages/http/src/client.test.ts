import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { httpClient } from './client.js';

function startServer(label: string): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ servedBy: label }));
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

describe('httpClient failover (Part 0.2)', () => {
  let s1: { server: http.Server; url: string };
  let s2: { server: http.Server; url: string };
  let s3: { server: http.Server; url: string };

  beforeAll(async () => {
    [s1, s2, s3] = await Promise.all([
      startServer('one'),
      startServer('two'),
      startServer('three'),
    ]);
    // Stop server #2 to simulate a crashed replica (ECONNREFUSED).
    await closeServer(s2.server);
  });

  afterAll(async () => {
    await Promise.all([closeServer(s1.server), closeServer(s3.server)]);
  });

  it('round-robins across comma-separated baseUrls and fails over cleanly past a stopped server', async () => {
    const client = httpClient({
      baseUrl: `${s1.url},${s2.url},${s3.url}`,
      timeoutMs: 1500,
      maxRetries: 0,
    });

    const counts: Record<string, number> = {};
    for (let i = 0; i < 12; i++) {
      const res = await client.get<{ servedBy: string }>('/ping');
      counts[res.servedBy] = (counts[res.servedBy] ?? 0) + 1;
    }

    expect(counts.two ?? 0).toBe(0);
    expect(counts.one).toBe(6);
    expect(counts.three).toBe(6);
  });
});
