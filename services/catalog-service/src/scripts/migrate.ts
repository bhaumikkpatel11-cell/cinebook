import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, postgresUrl } from '@cinebook/config';
import { runMigrations } from '@cinebook/db';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, '../../migrations');

const { DATABASE_URL } = loadConfig(z.object({ DATABASE_URL: postgresUrl }));
await runMigrations({ databaseUrl: DATABASE_URL, dir: migrationsDir });
console.log('catalog-service migrations complete');
