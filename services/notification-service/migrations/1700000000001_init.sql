CREATE TABLE IF NOT EXISTS notifications (
  id uuid PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE,
  user_id uuid NOT NULL,
  type text NOT NULL,
  status text NOT NULL CHECK (status IN ('SENT', 'FAILED')),
  error text,
  sent_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS processed_events (
  event_id uuid PRIMARY KEY,
  processed_at timestamptz NOT NULL DEFAULT now()
);
