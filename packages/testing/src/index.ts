import { randomBytes } from 'node:crypto';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer } from '@testcontainers/redis';
import { runner as migrateRunner } from 'node-pg-migrate';
import pg from 'pg';

export interface StartedContainer {
  url: string;
  stop: () => Promise<void>;
}

export interface TestDb {
  name: string;
  url: string;
  pool: pg.Pool;
  drop: () => Promise<void>;
}

export async function startPostgres(): Promise<StartedContainer> {
  const container = await new PostgreSqlContainer('postgres:17-alpine').start();
  return {
    url: container.getConnectionUri(),
    stop: async () => {
      await container.stop();
    },
  };
}

export async function startRedis(): Promise<StartedContainer> {
  const container = await new RedisContainer('redis:7.4-alpine').start();
  return {
    url: container.getConnectionUrl(),
    stop: async () => {
      await container.stop();
    },
  };
}

export function buildDatabaseUrl(baseUrl: string, databaseName: string): string {
  const parsed = new URL(baseUrl);
  parsed.pathname = `/${databaseName}`;
  return parsed.toString();
}

export async function createTestDb(adminUrl: string, migrationsDir?: string): Promise<TestDb> {
  const name = `test_${randomBytes(8).toString('hex')}`;
  const adminPool = new pg.Pool({ connectionString: adminUrl, max: 1 });

  try {
    await adminPool.query(`CREATE DATABASE "${name}"`);
  } finally {
    await adminPool.end();
  }

  const dbUrl = buildDatabaseUrl(adminUrl, name);

  if (migrationsDir) {
    await migrateRunner({
      databaseUrl: dbUrl,
      dir: migrationsDir,
      direction: 'up',
      migrationsTable: 'pgmigrations',
      log: () => undefined,
    });
  }

  const pool = new pg.Pool({ connectionString: dbUrl, max: 10 });

  const drop = async () => {
    await pool.end();
    const cleanupPool = new pg.Pool({ connectionString: adminUrl, max: 1 });
    try {
      await cleanupPool.query(
        `SELECT pg_terminate_backend(pid)
         FROM pg_stat_activity
         WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [name],
      );
      await cleanupPool.query(`DROP DATABASE IF EXISTS "${name}"`);
    } finally {
      await cleanupPool.end();
    }
  };

  return { name, url: dbUrl, pool, drop };
}
