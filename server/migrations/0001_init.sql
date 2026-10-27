-- Ids are prefixed, time-sortable strings such as "msg_01JB8Z...", so they read well in logs and URLs.

CREATE TABLE users (
  id            text PRIMARY KEY,
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id         text PRIMARY KEY,           -- SHA-256 of the cookie value
  user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE apps (
  id         text PRIMARY KEY,
  user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE api_keys (
  id           text PRIMARY KEY,
  app_id       text NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  prefix       text NOT NULL,             -- first characters, shown in the dashboard
  hash         text NOT NULL UNIQUE,      -- SHA-256 of the full key; the key itself is never stored
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);

CREATE TABLE endpoints (
  id          text PRIMARY KEY,
  app_id      text NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  url         text NOT NULL,
  description text NOT NULL DEFAULT '',
  secret      text NOT NULL,              -- "whsec_" + base64 key, used to sign requests
  event_types text[] NOT NULL DEFAULT '{}', -- empty means every event type
  disabled    boolean NOT NULL DEFAULT false,
  disabled_reason text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX endpoints_app ON endpoints (app_id);

CREATE TABLE events (
  id              text PRIMARY KEY,
  app_id          text NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  type            text NOT NULL,
  payload         jsonb NOT NULL,
  idempotency_key text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (app_id, idempotency_key)
);
CREATE INDEX events_app_created ON events (app_id, created_at DESC);

-- The delivery queue. Workers claim due rows with FOR UPDATE SKIP LOCKED.
CREATE TABLE deliveries (
  id              text PRIMARY KEY,
  event_id        text NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  endpoint_id     text NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
  status          text NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'delivering', 'succeeded', 'failed')),
  attempt_count   integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until    timestamptz,
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz
);
CREATE INDEX deliveries_due ON deliveries (next_attempt_at) WHERE status = 'pending';
CREATE INDEX deliveries_leased ON deliveries (locked_until) WHERE status = 'delivering';
CREATE INDEX deliveries_event ON deliveries (event_id);
CREATE INDEX deliveries_endpoint ON deliveries (endpoint_id, created_at DESC);

CREATE TABLE attempts (
  id              text PRIMARY KEY,
  delivery_id     text NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
  attempt         integer NOT NULL,
  started_at      timestamptz NOT NULL,
  duration_ms     integer NOT NULL,
  response_status integer,                -- null when the request never got a response
  response_body   text,                   -- first 4 KB
  error           text
);
CREATE INDEX attempts_delivery ON attempts (delivery_id, attempt);
CREATE INDEX attempts_started ON attempts (started_at);
