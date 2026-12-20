CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('organizer','customer')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS events (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organizer_id      UUID NOT NULL REFERENCES users(id),
  title             TEXT NOT NULL,
  description       TEXT NOT NULL DEFAULT '',
  venue             TEXT NOT NULL,
  starts_at         TIMESTAMPTZ NOT NULL,
  price_cents       INTEGER NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  total_tickets     INTEGER NOT NULL CHECK (total_tickets >= 0),
  available_tickets INTEGER NOT NULL CHECK (available_tickets >= 0),   -- DB-level guard against overselling
  status            TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published','cancelled')),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_events_starts_at ON events (starts_at);
CREATE INDEX IF NOT EXISTS idx_events_organizer ON events (organizer_id);

CREATE TABLE IF NOT EXISTS bookings (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id        UUID NOT NULL REFERENCES events(id),
  user_id         UUID NOT NULL REFERENCES users(id),
  quantity        INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 10),
  total_cents     INTEGER NOT NULL,
  status          TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','cancelled')),
  idempotency_key TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bookings_event ON bookings (event_id) WHERE status = 'confirmed';
CREATE INDEX IF NOT EXISTS idx_bookings_user  ON bookings (user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bookings_idem ON bookings (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
