import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '@cinebook/db';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, '../../migrations');
const MIGRATION_ADVISORY_LOCK_ID = 88421005;

export async function runBookingMigrations(databaseUrl: string): Promise<void> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_ID]);
    try {
      await runMigrations({
        databaseUrl,
        dir: MIGRATIONS_DIR,
      });
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_ID]);
    }
  } finally {
    await client.end();
  }
}
