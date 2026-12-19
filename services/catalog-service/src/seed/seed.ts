import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ScreenLayout } from '@cinebook/contracts/catalog';
import type { Pool } from '@cinebook/db';
import { uuidv7 } from 'uuidv7';
import { computeLayoutCapacity } from '../pricing.js';
import { LAYOUT_TEMPLATES } from './layouts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fallbackMoviesPath = path.resolve(__dirname, '../../seed/movies.fallback.json');

interface SeedCity {
  slug: string;
  name: string;
  state: string;
  theaters: Array<{
    slug: string;
    name: string;
    address: string;
    amenities: string[];
    screens: Array<{ name: string; template: keyof typeof LAYOUT_TEMPLATES }>;
  }>;
}

const SEED_DATA: SeedCity[] = [
  {
    slug: 'bengaluru',
    name: 'Bengaluru',
    state: 'Karnataka',
    theaters: [
      {
        slug: 'blr-orion-luxe',
        name: 'Orion Luxe Cinemas',
        address: 'Dr. Rajkumar Road, Rajajinagar',
        amenities: ['Dolby Atmos', 'Recliners', 'Food & beverage', 'Parking', 'Wheelchair access'],
        screens: [
          { name: 'Audi 1 (IMAX)', template: 'imax' },
          { name: 'Audi 2', template: 'standard' },
          { name: 'Audi 3', template: 'compact' },
          { name: 'Audi 4', template: 'standard' },
        ],
      },
      {
        slug: 'blr-indiranagar-pulse',
        name: 'Indiranagar Pulse',
        address: '100 Feet Road, Indiranagar',
        amenities: ['Dolby Atmos', 'Food & beverage', 'Parking'],
        screens: [
          { name: 'Screen 1', template: 'standard' },
          { name: 'Screen 2', template: 'compact' },
          { name: 'Screen 3', template: 'standard' },
        ],
      },
      {
        slug: 'blr-whitefield-prism',
        name: 'Whitefield Prism',
        address: 'ITPL Main Road, Whitefield',
        amenities: ['Recliners', 'Food & beverage', 'Parking', 'Wheelchair access'],
        screens: [
          { name: 'Screen 1', template: 'standard' },
          { name: 'Screen 2', template: 'standard' },
          { name: 'Screen 3', template: 'compact' },
        ],
      },
    ],
  },
  {
    slug: 'mumbai',
    name: 'Mumbai',
    state: 'Maharashtra',
    theaters: [
      {
        slug: 'mum-lower-parel-dome',
        name: 'Phoenix Dome Multiplex',
        address: 'Senapati Bapat Marg, Lower Parel',
        amenities: ['Dolby Atmos', 'Recliners', 'Food & beverage', 'Parking', 'Wheelchair access'],
        screens: [
          { name: 'IMAX Laser', template: 'imax' },
          { name: 'Audi 2', template: 'standard' },
          { name: 'Audi 3', template: 'standard' },
          { name: 'Audi 4', template: 'compact' },
        ],
      },
      {
        slug: 'mum-bandra-metro',
        name: 'Bandra Metro House',
        address: 'Linking Road, Bandra West',
        amenities: ['Dolby Atmos', 'Food & beverage', 'Wheelchair access'],
        screens: [
          { name: 'Screen 1', template: 'standard' },
          { name: 'Screen 2', template: 'compact' },
          { name: 'Screen 3', template: 'compact' },
        ],
      },
      {
        slug: 'mum-andheri-vista',
        name: 'Andheri Vista Cinemas',
        address: 'New Link Road, Andheri West',
        amenities: ['Recliners', 'Parking', 'Food & beverage'],
        screens: [
          { name: 'Screen 1', template: 'standard' },
          { name: 'Screen 2', template: 'standard' },
          { name: 'Screen 3', template: 'compact' },
        ],
      },
    ],
  },
  {
    slug: 'delhi',
    name: 'Delhi',
    state: 'Delhi NCR',
    theaters: [
      {
        slug: 'del-saket-aurora',
        name: 'Saket Aurora Cinemas',
        address: 'Press Enclave Road, Saket',
        amenities: ['Dolby Atmos', 'Recliners', 'Food & beverage', 'Parking', 'Wheelchair access'],
        screens: [
          { name: 'IMAX Hall', template: 'imax' },
          { name: 'Audi 2', template: 'standard' },
          { name: 'Audi 3', template: 'compact' },
        ],
      },
      {
        slug: 'del-cp-regal',
        name: 'Connaught Regal',
        address: 'Inner Circle, Connaught Place',
        amenities: ['Dolby Atmos', 'Food & beverage', 'Wheelchair access'],
        screens: [
          { name: 'Screen 1', template: 'standard' },
          { name: 'Screen 2', template: 'standard' },
          { name: 'Screen 3', template: 'compact' },
        ],
      },
      {
        slug: 'del-vasant-marquis',
        name: 'Vasant Marquis',
        address: 'Nelson Mandela Marg, Vasant Kunj',
        amenities: ['Recliners', 'Parking', 'Food & beverage'],
        screens: [
          { name: 'Screen 1', template: 'standard' },
          { name: 'Screen 2', template: 'compact' },
          { name: 'Screen 3', template: 'standard' },
        ],
      },
    ],
  },
  {
    slug: 'hyderabad',
    name: 'Hyderabad',
    state: 'Telangana',
    theaters: [
      {
        slug: 'hyd-banjara-arc',
        name: 'Banjara Arc Cinemas',
        address: 'Road No. 12, Banjara Hills',
        amenities: ['Dolby Atmos', 'Recliners', 'Food & beverage', 'Parking', 'Wheelchair access'],
        screens: [
          { name: 'IMAX Experience', template: 'imax' },
          { name: 'Audi 2', template: 'standard' },
          { name: 'Audi 3', template: 'standard' },
        ],
      },
      {
        slug: 'hyd-hitech-grid',
        name: 'HITEC Grid Multiplex',
        address: 'Madhapur Main Road, HITEC City',
        amenities: ['Dolby Atmos', 'Parking', 'Food & beverage'],
        screens: [
          { name: 'Screen 1', template: 'standard' },
          { name: 'Screen 2', template: 'compact' },
          { name: 'Screen 3', template: 'compact' },
        ],
      },
      {
        slug: 'hyd-gachibowli-orbit',
        name: 'Gachibowli Orbit',
        address: 'Financial District, Gachibowli',
        amenities: ['Recliners', 'Parking', 'Wheelchair access'],
        screens: [
          { name: 'Screen 1', template: 'standard' },
          { name: 'Screen 2', template: 'standard' },
          { name: 'Screen 3', template: 'compact' },
        ],
      },
    ],
  },
  {
    slug: 'chennai',
    name: 'Chennai',
    state: 'Tamil Nadu',
    theaters: [
      {
        slug: 'maa-velachery-spectrum',
        name: 'Velachery Spectrum',
        address: 'Velachery Bypass Road, Velachery',
        amenities: ['Dolby Atmos', 'Recliners', 'Food & beverage', 'Parking', 'Wheelchair access'],
        screens: [
          { name: 'IMAX Screen', template: 'imax' },
          { name: 'Audi 2', template: 'standard' },
          { name: 'Audi 3', template: 'standard' },
        ],
      },
      {
        slug: 'maa-anna-nagar-classic',
        name: 'Anna Nagar Classic',
        address: '2nd Avenue, Anna Nagar',
        amenities: ['Dolby Atmos', 'Food & beverage', 'Parking'],
        screens: [
          { name: 'Screen 1', template: 'standard' },
          { name: 'Screen 2', template: 'compact' },
          { name: 'Screen 3', template: 'compact' },
        ],
      },
      {
        slug: 'maa-adyar-pavilion',
        name: 'Adyar Pavilion',
        address: 'Sardar Patel Road, Adyar',
        amenities: ['Recliners', 'Wheelchair access', 'Food & beverage'],
        screens: [
          { name: 'Screen 1', template: 'standard' },
          { name: 'Screen 2', template: 'standard' },
          { name: 'Screen 3', template: 'compact' },
        ],
      },
    ],
  },
];

interface FallbackMovie {
  slug: string;
  title: string;
  overview: string;
  runtimeMin: number;
  releaseDate: string;
  certification: string;
  languages: string[];
  genres: string[];
  posterPath: string | null;
  backdropPath: string | null;
  rating: number;
  popularity: number;
  trailerYoutubeKey: string | null;
  status: 'NOW_SHOWING' | 'UPCOMING' | 'ARCHIVED';
}

export async function seedCatalogInfra(pool: Pool): Promise<{
  cities: number;
  theaters: number;
  screens: number;
}> {
  let cityCount = 0;
  let theaterCount = 0;
  let screenCount = 0;

  for (const city of SEED_DATA) {
    await pool.query(
      `INSERT INTO cities (id, slug, name, state)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, state = EXCLUDED.state`,
      [uuidv7(), city.slug, city.name, city.state],
    );
    const cityRow = await pool.query<{ id: string }>('SELECT id FROM cities WHERE slug = $1', [
      city.slug,
    ]);
    const cityId = cityRow.rows[0]!.id;
    cityCount += 1;

    for (const theater of city.theaters) {
      await pool.query(
        `INSERT INTO theaters (id, city_id, slug, name, address, amenities)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (slug) DO UPDATE SET
           city_id = EXCLUDED.city_id,
           name = EXCLUDED.name,
           address = EXCLUDED.address,
           amenities = EXCLUDED.amenities,
           updated_at = now()`,
        [uuidv7(), cityId, theater.slug, theater.name, theater.address, theater.amenities],
      );
      const theaterRow = await pool.query<{ id: string }>(
        'SELECT id FROM theaters WHERE slug = $1',
        [theater.slug],
      );
      const theaterId = theaterRow.rows[0]!.id;
      theaterCount += 1;

      for (const screen of theater.screens) {
        const layout: ScreenLayout = LAYOUT_TEMPLATES[screen.template];
        const capacity = computeLayoutCapacity(layout);
        await pool.query(
          `INSERT INTO screens (id, theater_id, name, layout, capacity)
           VALUES ($1, $2, $3, $4::jsonb, $5)
           ON CONFLICT (theater_id, name) DO NOTHING`,
          [uuidv7(), theaterId, screen.name, JSON.stringify(layout), capacity],
        );
        screenCount += 1;
      }
    }
  }

  return { cities: cityCount, theaters: theaterCount, screens: screenCount };
}

export async function seedFallbackMovies(pool: Pool): Promise<number> {
  const raw = await readFile(fallbackMoviesPath, 'utf8');
  const movies = JSON.parse(raw) as FallbackMovie[];

  // Use deterministic negative synthetic tmdb_ids for fallback movies so upserts remain 100% idempotent.
  for (let i = 0; i < movies.length; i++) {
    const m = movies[i]!;
    const syntheticKey = -(i + 1);
    await pool.query(
      `INSERT INTO movies (
        id, tmdb_id, title, overview, runtime_min, release_date, certification,
        languages, genres, poster_path, backdrop_path, rating, popularity,
        trailer_youtube_key, status, source
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10, $11, $12, $13,
        $14, $15, 'FALLBACK'
      )
      ON CONFLICT (tmdb_id) DO UPDATE SET
        title = EXCLUDED.title,
        overview = EXCLUDED.overview,
        runtime_min = EXCLUDED.runtime_min,
        release_date = EXCLUDED.release_date,
        certification = EXCLUDED.certification,
        languages = EXCLUDED.languages,
        genres = EXCLUDED.genres,
        rating = EXCLUDED.rating,
        popularity = EXCLUDED.popularity,
        status = EXCLUDED.status,
        source = 'FALLBACK',
        updated_at = now()`,
      [
        uuidv7(),
        syntheticKey,
        m.title,
        m.overview,
        m.runtimeMin,
        m.releaseDate,
        m.certification,
        m.languages,
        m.genres,
        m.posterPath,
        m.backdropPath,
        m.rating,
        m.popularity,
        m.trailerYoutubeKey,
        m.status,
      ],
    );
  }

  return movies.length;
}
