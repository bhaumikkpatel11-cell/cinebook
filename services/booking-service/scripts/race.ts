import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { uuidv7 } from 'uuidv7';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CACHE_PATH = path.resolve(__dirname, '../.race-users.json');

function parseArg(name: string, fallback: string): string {
  const args = process.argv.slice(2);
  const idx = args.indexOf(`--${name}`);
  if (idx !== -1 && args[idx + 1]) return args[idx + 1]!;
  return fallback;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[idx]! * 10) / 10;
}

interface CachedPool {
  gatewayUrl: string;
  tokens: string[];
}

function loadCachedTokens(gatewayUrl: string): string[] {
  if (!fs.existsSync(CACHE_PATH)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8')) as CachedPool;
    if (parsed.gatewayUrl === gatewayUrl && Array.isArray(parsed.tokens)) {
      return parsed.tokens;
    }
  } catch {
    // Ignore corrupt cache.
  }
  return [];
}

function saveCachedTokens(gatewayUrl: string, tokens: string[]): void {
  fs.writeFileSync(CACHE_PATH, JSON.stringify({ gatewayUrl, tokens }), 'utf8');
}

async function ensureUserTokens(gatewayUrl: string, n: number): Promise<string[]> {
  const cached = loadCachedTokens(gatewayUrl);
  if (cached.length >= n) {
    console.log(`Reusing ${n} cached user tokens from .race-users.json`);
    return cached.slice(0, n);
  }

  const needed = n - cached.length;
  console.log(
    `Creating ${needed} new users via ${gatewayUrl}/api/auth/signup (cached=${cached.length}, concurrency=20)...`,
  );
  const tokens = [...cached];
  const runTag = Date.now();
  const batchSize = 20;

  for (let i = 0; i < needed; i += batchSize) {
    const end = Math.min(needed, i + batchSize);
    const batch = Array.from({ length: end - i }, async (_, offset) => {
      const idx = i + offset;
      const email = `race-${runTag}-${idx}@cinebook.dev`;
      const res = await fetch(`${gatewayUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email,
          password: 'RacePassword123!',
          name: `Racer ${idx}`,
        }),
      });
      if (!res.ok) {
        const txt = await res.text();
        throw new Error(`Signup failed (${res.status}): ${txt}`);
      }
      const json = (await res.json()) as { accessToken: string };
      return json.accessToken;
    });
    const batchTokens = await Promise.all(batch);
    tokens.push(...batchTokens);
  }

  saveCachedTokens(gatewayUrl, tokens);
  return tokens.slice(0, n);
}

async function main() {
  const gatewayUrl = parseArg(
    'gateway',
    process.env.GATEWAY_URL ?? 'http://localhost:8080',
  ).replace(/\/+$/, '');
  const n = Number(parseArg('n', '1000'));
  const showId = parseArg('show', '');
  const seat = parseArg('seat', 'E7').toUpperCase();
  const concurrency = Number(parseArg('concurrency', String(n)));

  if (!showId) {
    console.error(
      'Usage: pnpm --filter @cinebook/booking-service race --n 1000 --show <showId> --seat E7',
    );
    process.exit(1);
  }

  const tokens = await ensureUserTokens(gatewayUrl, n);
  console.log(
    `Firing ${n} concurrent holds through ${gatewayUrl} for show=${showId} seat=${seat} (concurrency=${concurrency})...`,
  );

  const latencies: number[] = [];
  let succeeded = 0;
  let conflicts = 0;
  let otherErrors = 0;
  const servedByCounts = new Map<string, number>();
  const statusCounts = new Map<number, number>();
  let winnerServedBy = '';

  const startAll = performance.now();

  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, n) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= n) break;
      const token = tokens[idx]!;
      const t0 = performance.now();
      try {
        const res = await fetch(`${gatewayUrl}/api/bookings/hold`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
            'idempotency-key': uuidv7(),
          },
          body: JSON.stringify({ showId, seats: [seat] }),
        });
        const elapsed = performance.now() - t0;
        latencies.push(elapsed);
        statusCounts.set(res.status, (statusCounts.get(res.status) ?? 0) + 1);

        const servedBy = res.headers.get('x-served-by') ?? 'unknown';
        servedByCounts.set(servedBy, (servedByCounts.get(servedBy) ?? 0) + 1);

        if (res.status === 201) {
          succeeded += 1;
          winnerServedBy = servedBy;
        } else if (res.status === 409) {
          conflicts += 1;
        } else {
          otherErrors += 1;
        }
      } catch {
        latencies.push(performance.now() - t0);
        otherErrors += 1;
      }
    }
  });

  await Promise.all(workers);
  const totalMs = Math.round(performance.now() - startAll);
  latencies.sort((a, b) => a - b);

  console.log('\n=== Race Results ===');
  console.log(`Total requests:   ${n}`);
  console.log(`Duration:         ${totalMs} ms`);
  console.log(`Succeeded (201):  ${succeeded} (winner served by: ${winnerServedBy || 'none'})`);
  console.log(`Conflicts (409):  ${conflicts}`);
  console.log(`Other errors:     ${otherErrors}`);
  console.log(`Status counts:    ${JSON.stringify(Object.fromEntries(statusCounts))}`);
  console.log(`Served by:        ${JSON.stringify(Object.fromEntries(servedByCounts))}`);
  console.log(`Latency p50:      ${percentile(latencies, 50)} ms`);
  console.log(`Latency p95:      ${percentile(latencies, 95)} ms`);
  console.log(`Latency p99:      ${percentile(latencies, 99)} ms`);

  if (succeeded !== 1 || otherErrors > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
