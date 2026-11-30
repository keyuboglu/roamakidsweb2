-- The Great Signal pledges (lib/pledges.ts). Aggregate counters only: no pledge rows, no IP, no free text.
CREATE TABLE IF NOT EXISTS pledge_counts (
  dimension TEXT NOT NULL CHECK (dimension IN ('total', 'country', 'lang', 'src')),
  bucket TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (dimension, bucket)
);
CREATE TABLE IF NOT EXISTS pledge_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  updated TEXT
);
-- Daily-salted HMAC of the network address; each row is deleted 24 h after it was created.
CREATE TABLE IF NOT EXISTS pledge_rate (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS pledge_rate_expires ON pledge_rate (expires_at);
