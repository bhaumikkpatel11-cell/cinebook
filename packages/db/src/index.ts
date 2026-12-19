import { runner as migrateRunner } from 'node-pg-migrate';
import pg, { type Pool, type PoolClient } from 'pg';

export type { Pool, PoolClient };

export interface CreatePoolOptions {
  connectionString: string;
  max?: number;
  statementTimeoutMs?: number;
  lockTimeoutMs?: number;
  idleInTransactionSessionTimeoutMs?: number;
  applicationName?: string;
}

export function createPool(options: CreatePoolOptions): Pool {
  const {
    connectionString,
    max = 10,
    statementTimeoutMs = 5000,
    lockTimeoutMs = 3000,
    idleInTransactionSessionTimeoutMs = 10_000,
    applicationName,
  } = options;

  const pgOptions = [
    `-c statement_timeout=${statementTimeoutMs}`,
    `-c lock_timeout=${lockTimeoutMs}`,
    `-c idle_in_transaction_session_timeout=${idleInTransactionSessionTimeoutMs}`,
  ].join(' ');

  return new pg.Pool({
    connectionString,
    max,
    application_name: applicationName,
    options: pgOptions,
  });
}

interface PgErrorLike {
  code?: unknown;
  constraint?: unknown;
}

function getPgCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as PgErrorLike).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  if (getPgCode(err) !== '23505') return false;
  if (!constraint) return true;
  return (err as PgErrorLike).constraint === constraint;
}

export function isDeadlock(err: unknown): boolean {
  return getPgCode(err) === '40P01';
}

export function isSerializationFailure(err: unknown): boolean {
  return getPgCode(err) === '40001';
}

export type IsolationLevel = 'read committed' | 'repeatable read' | 'serializable';

export interface WithTransactionOptions {
  isolation?: IsolationLevel;
  retries?: number;
  baseDelayMs?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
  options: WithTransactionOptions = {},
): Promise<T> {
  const { isolation, retries = 3, baseDelayMs = 25 } = options;
  const beginSql = isolation ? `BEGIN ISOLATION LEVEL ${isolation.toUpperCase()}` : 'BEGIN';

  for (let attempt = 0; attempt <= retries; attempt++) {
    const client = await pool.connect();
    try {
      await client.query(beginSql);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure (for example, broken connection).
      }

      const retryable = isDeadlock(err) || isSerializationFailure(err);
      if (retryable && attempt < retries) {
        const delay = baseDelayMs * 2 ** attempt + Math.random() * baseDelayMs;
        await sleep(delay);
        continue;
      }

      throw err;
    } finally {
      client.release();
    }
  }

  throw new Error('withTransaction exited unexpectedly without returning or throwing');
}

export interface RunMigrationsOptions {
  databaseUrl: string;
  dir: string;
  migrationsTable?: string;
}

export async function runMigrations(options: RunMigrationsOptions): Promise<void> {
  const { databaseUrl, dir, migrationsTable = 'pgmigrations' } = options;
  await migrateRunner({
    databaseUrl,
    dir,
    direction: 'up',
    migrationsTable,
    log: () => undefined,
  });
}

export async function checkDb(pool: Pool): Promise<'ok' | 'fail'> {
  try {
    await pool.query('SELECT 1');
    return 'ok';
  } catch {
    return 'fail';
  }
}
