CREATE TABLE IF NOT EXISTS payments (
  id uuid PRIMARY KEY,
  booking_id uuid NOT NULL,
  user_id uuid NOT NULL,
  amount_paise int NOT NULL CHECK (amount_paise > 0),
  currency text NOT NULL DEFAULT 'INR',
  status text NOT NULL CHECK (status IN (
    'CREATED',
    'PROCESSING',
    'SUCCEEDED',
    'FAILED',
    'REFUND_PENDING',
    'REFUNDED'
  )),
  scenario text NOT NULL,
  provider_ref text UNIQUE,
  refund_ref text UNIQUE,
  failure_reason text,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_one_live_payment_per_booking
  ON payments (booking_id)
  WHERE status <> 'FAILED';

CREATE INDEX IF NOT EXISTS idx_payments_booking_created
  ON payments (booking_id, created_at DESC);

CREATE TABLE IF NOT EXISTS idempotency_keys (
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

CREATE INDEX IF NOT EXISTS idx_payment_idempotency_created_at
  ON idempotency_keys (created_at);

CREATE TABLE IF NOT EXISTS webhook_events (
  provider_event_id text PRIMARY KEY,
  type text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  payload jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS outbox (
  id uuid PRIMARY KEY,
  aggregate_id uuid NOT NULL,
  type text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_payment_outbox_unpublished
  ON outbox (created_at, id)
  WHERE published_at IS NULL;

CREATE TABLE IF NOT EXISTS processed_events (
  event_id uuid PRIMARY KEY,
  processed_at timestamptz NOT NULL DEFAULT now()
);
