import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPool, runMigrations } from '@cinebook/db';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, '../../migrations');
const PAYMENT_MIGRATION_LOCK_KEY = 4004001;

export async function runPaymentMigrations(databaseUrl: string): Promise<void> {
  const pool = createPool({
    connectionString: databaseUrl,
    max: 2,
    applicationName: 'payment-migrate',
  });
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [PAYMENT_MIGRATION_LOCK_KEY]);
    await runMigrations({ databaseUrl, dir: migrationsDir });
  } finally {
    await client
      .query('SELECT pg_advisory_unlock($1)', [PAYMENT_MIGRATION_LOCK_KEY])
      .catch(() => {});
    client.release();
    await pool.end();
  }
}
