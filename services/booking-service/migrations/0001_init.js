/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  pgm.sql(`
    CREATE TABLE bookings (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL,
      show_id uuid NOT NULL,
      show_starts_at timestamptz NOT NULL,
      status text NOT NULL CHECK (status IN ('PENDING', 'CONFIRMED', 'FAILED', 'EXPIRED', 'CANCELLED')),
      total_paise int NOT NULL CHECK (total_paise >= 0),
      expires_at timestamptz NOT NULL,
      payment_id uuid,
      close_reason text,
      version int NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE booking_seats (
      id uuid PRIMARY KEY,
      booking_id uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      show_id uuid NOT NULL,
      seat_code text NOT NULL CHECK (seat_code ~ '^[A-Z]{1,2}[0-9]{1,2}$'),
      tier text NOT NULL,
      price_paise int NOT NULL CHECK (price_paise >= 0),
      active boolean NOT NULL DEFAULT true
    );

    CREATE UNIQUE INDEX uq_active_seat
      ON booking_seats (show_id, seat_code)
      WHERE active;

    CREATE UNIQUE INDEX uq_one_pending_per_user_show
      ON bookings (user_id, show_id)
      WHERE status = 'PENDING';

    CREATE INDEX bookings_user_created_idx
      ON bookings (user_id, created_at DESC, id DESC);

    CREATE INDEX bookings_pending_expires_idx
      ON bookings (status, expires_at)
      WHERE status = 'PENDING';

    CREATE INDEX booking_seats_booking_id_idx
      ON booking_seats (booking_id);

    CREATE TABLE idempotency_keys (
      user_id uuid NOT NULL,
      key uuid NOT NULL,
      request_hash text NOT NULL,
      status text NOT NULL CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
      response_code int,
      response_body jsonb,
      locked_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, key)
    );

    CREATE TABLE outbox (
      id uuid PRIMARY KEY,
      aggregate_id uuid NOT NULL,
      type text NOT NULL,
      payload jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      published_at timestamptz
    );

    CREATE INDEX outbox_unpublished_idx
      ON outbox (created_at)
      WHERE published_at IS NULL;

    CREATE TABLE processed_events (
      event_id uuid PRIMARY KEY,
      processed_at timestamptz NOT NULL DEFAULT now()
    );
  `);
}

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function down(pgm) {
  pgm.sql(`
    DROP TABLE IF EXISTS processed_events;
    DROP TABLE IF EXISTS outbox;
    DROP TABLE IF EXISTS idempotency_keys;
    DROP TABLE IF EXISTS booking_seats;
    DROP TABLE IF EXISTS bookings;
  `);
}
