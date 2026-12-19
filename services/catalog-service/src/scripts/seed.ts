import { createPool } from '@cinebook/db';
import { loadCatalogConfig } from '../config.js';
import { seedCatalogInfra, seedFallbackMovies } from '../seed/seed.js';

const config = loadCatalogConfig();
const pool = createPool({ connectionString: config.DATABASE_URL, applicationName: 'catalog-seed' });

try {
  const infra = await seedCatalogInfra(pool);
  console.log('Seeded catalog infrastructure:', infra);
  if (!config.TMDB_READ_TOKEN.trim()) {
    const movies = await seedFallbackMovies(pool);
    console.log('Seeded fallback movies:', movies);
  }
} finally {
  await pool.end();
}
