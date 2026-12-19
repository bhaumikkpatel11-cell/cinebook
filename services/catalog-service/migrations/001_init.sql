-- Up Migration
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE FUNCTION cinebook_cleanup_end(ts timestamptz) RETURNS timestamptz
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS
$$ SELECT ts + interval '20 minutes' $$;

CREATE TABLE cities (
  id uuid PRIMARY KEY,
  slug text UNIQUE NOT NULL,
  name text NOT NULL,
  state text NOT NULL
);

CREATE TABLE movies (
  id uuid PRIMARY KEY,
  tmdb_id int UNIQUE,
  title text NOT NULL,
  overview text,
  runtime_min int NOT NULL CHECK (runtime_min BETWEEN 30 AND 300),
  release_date date,
  certification text,
  languages text[] NOT NULL DEFAULT '{}',
  genres text[] NOT NULL DEFAULT '{}',
  poster_path text,
  backdrop_path text,
  rating numeric(3, 1),
  popularity numeric NOT NULL DEFAULT 0,
  trailer_youtube_key text,
  status text NOT NULL CHECK (status IN ('NOW_SHOWING', 'UPCOMING', 'ARCHIVED')),
  source text NOT NULL CHECK (source IN ('TMDB', 'FALLBACK', 'ADMIN')),
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE theaters (
  id uuid PRIMARY KEY,
  city_id uuid NOT NULL REFERENCES cities (id) ON DELETE CASCADE,
  slug text UNIQUE NOT NULL,
  name text NOT NULL,
  address text NOT NULL,
  amenities text[] NOT NULL DEFAULT '{}',
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE screens (
  id uuid PRIMARY KEY,
  theater_id uuid NOT NULL REFERENCES theaters (id) ON DELETE CASCADE,
  name text NOT NULL,
  layout jsonb NOT NULL,
  capacity int NOT NULL CHECK (capacity > 0),
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (theater_id, name)
);

CREATE TABLE shows (
  id uuid PRIMARY KEY,
  movie_id uuid NOT NULL REFERENCES movies (id) ON DELETE CASCADE,
  screen_id uuid NOT NULL REFERENCES screens (id) ON DELETE CASCADE,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  format text NOT NULL CHECK (format IN ('2D', '3D', 'IMAX', '4DX')),
  language text NOT NULL,
  status text NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED', 'CANCELLED')),
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  CONSTRAINT no_overlap EXCLUDE USING gist (
    screen_id WITH =,
    tstzrange(starts_at, cinebook_cleanup_end(ends_at)) WITH &&
  ) WHERE (status = 'SCHEDULED')
);

CREATE INDEX idx_movies_status_pop_id ON movies (status, popularity DESC, id);
CREATE INDEX idx_movies_genres_gin ON movies USING gin (genres);
CREATE INDEX idx_movies_title_trgm ON movies USING gin (title gin_trgm_ops);
CREATE INDEX idx_theaters_city_id ON theaters (city_id);
CREATE INDEX idx_shows_movie_starts_at ON shows (movie_id, starts_at);
CREATE INDEX idx_shows_screen_starts_at ON shows (screen_id, starts_at);

-- Down Migration
DROP TABLE IF EXISTS shows;
DROP TABLE IF EXISTS screens;
DROP TABLE IF EXISTS theaters;
DROP TABLE IF EXISTS movies;
DROP TABLE IF EXISTS cities;
DROP FUNCTION IF EXISTS cinebook_cleanup_end(timestamptz);
