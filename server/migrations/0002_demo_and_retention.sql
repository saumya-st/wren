-- Throwaway accounts behind the "Explore a live demo" button; they are deleted after a day.
ALTER TABLE users ADD COLUMN demo boolean NOT NULL DEFAULT false;
CREATE INDEX users_demo_created ON users (created_at) WHERE demo;

-- Retention deletes old events across all apps, oldest first.
CREATE INDEX events_created ON events (created_at);
CREATE INDEX sessions_expires ON sessions (expires_at);
