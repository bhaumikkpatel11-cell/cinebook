import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DEMO_SHOW_ID, evaluateInvariants } from './rules.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const map = {};
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    map[key] = val;
  }
  return map;
}

const fileEnv = loadEnvFile(path.join(rootDir, '.env'));
const env = (key, fallback) => process.env[key] ?? fileEnv[key] ?? fallback;

const settleArgIdx = process.argv.indexOf('--settle-ms');
const settleMs = settleArgIdx !== -1 ? Number(process.argv[settleArgIdx + 1] ?? 0) : 0;

const requireBooking = createRequire(path.join(rootDir, 'services/booking-service/package.json'));
const requireRedis = createRequire(path.join(rootDir, 'packages/redis/package.json'));
const pg = requireBooking('pg');
const Redis = requireRedis('ioredis');

const pgHost = env('POSTGRES_HOST', '127.0.0.1');
const pgPort = env('POSTGRES_HOST_PORT', '5434');
const pgUser = env('POSTGRES_USER', 'cinebook_admin');
const pgPass = env('POSTGRES_PASSWORD', 'cinebook_admin_dev');
const redisHost = env('REDIS_HOST', '127.0.0.1');
const redisPort = env('REDIS_HOST_PORT', '6380');

function dbUrl(dbName) {
  return `postgresql://${encodeURIComponent(pgUser)}:${encodeURIComponent(pgPass)}@${pgHost}:${pgPort}/${dbName}`;
}

async function readStreamGroups(redis, stream) {
  try {
    const raw = await redis.xinfo('GROUPS', stream);
    return raw.map((arr) => {
      const obj = {};
      for (let i = 0; i < arr.length; i += 2) {
        obj[arr[i]] = arr[i + 1];
      }
      return {
        stream,
        group: String(obj.name ?? 'unknown'),
        pending: Number(obj.pending ?? 0),
        lag: Number(obj.lag ?? 0),
      };
    });
  } catch {
    return [];
  }
}

async function main() {
  if (settleMs > 0) {
    await new Promise((r) => setTimeout(r, settleMs));
  }

  const bookingPool = new pg.Pool({ connectionString: dbUrl('cinebook_booking'), max: 3 });
  const paymentPool = new pg.Pool({ connectionString: dbUrl('cinebook_payment'), max: 3 });
  const notifPool = new pg.Pool({ connectionString: dbUrl('cinebook_notification'), max: 3 });
  const redis = new Redis(`redis://${redisHost}:${redisPort}`, { maxRetriesPerRequest: 2 });

  try {
    const [
      activeSeatsRes,
      bookingsRes,
      bookingOutboxConfirmedRes,
      bookingOutboxUnpubRes,
      paymentsRes,
      paymentOutboxUnpubRes,
      notificationsRes,
      bookingGroups,
      paymentGroups,
      dlqLength,
    ] = await Promise.all([
      bookingPool.query(
        `SELECT show_id, seat_code FROM booking_seats WHERE active AND show_id <> $1`,
        [DEMO_SHOW_ID],
      ),
      bookingPool.query(
        `SELECT id, show_id, status, total_paise, expires_at, created_at, updated_at
         FROM bookings
         WHERE show_id <> $1`,
        [DEMO_SHOW_ID],
      ),
      bookingPool.query(
        `SELECT id, aggregate_id, created_at
         FROM outbox
         WHERE type = 'booking.confirmed'`,
      ),
      bookingPool.query(
        `SELECT 'booking' AS source, id, aggregate_id, type, created_at
         FROM outbox
         WHERE published_at IS NULL`,
      ),
      paymentPool.query(
        `SELECT id, booking_id, status, amount_paise, created_at, updated_at FROM payments`,
      ),
      paymentPool.query(
        `SELECT 'payment' AS source, id, aggregate_id, type, created_at
         FROM outbox
         WHERE published_at IS NULL`,
      ),
      notifPool.query(
        `SELECT event_id, status FROM notifications WHERE type = 'booking.confirmed'`,
      ),
      readStreamGroups(redis, 'stream:booking'),
      readStreamGroups(redis, 'stream:payment'),
      redis.xlen('stream:dlq'),
    ]);

    const results = evaluateInvariants({
      nowMs: Date.now(),
      activeSeats: activeSeatsRes.rows,
      bookings: bookingsRes.rows,
      payments: paymentsRes.rows,
      confirmedOutboxEvents: bookingOutboxConfirmedRes.rows,
      confirmNotifications: notificationsRes.rows,
      streamGroups: [...bookingGroups, ...paymentGroups],
      dlqLength,
      unpublishedOutbox: [...bookingOutboxUnpubRes.rows, ...paymentOutboxUnpubRes.rows],
    });

    console.log('\nCineBook Invariant Check');
    console.log('========================');
    let failed = 0;
    for (const r of results) {
      const badge = r.pass ? 'PASS' : 'FAIL';
      if (!r.pass) failed += 1;
      console.log(`[${badge}] #${r.id} ${r.name} — ${r.details}`);
    }
    console.log('------------------------');
    console.log(`Summary: ${results.length - failed}/${results.length} passed, ${failed} failed\n`);

    process.exitCode = failed > 0 ? 1 : 0;
  } finally {
    await Promise.allSettled([bookingPool.end(), paymentPool.end(), notifPool.end(), redis.quit()]);
  }
}

main().catch((err) => {
  console.error('Invariant checker failed to run:', err);
  process.exit(2);
});
