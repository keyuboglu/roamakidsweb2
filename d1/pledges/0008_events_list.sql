-- "Next event" email list (roama.tech/events, Kerem 1 Dec 2026). Website only, never the Kids app. Apply BEFORE the code.
-- One row per email address the grown-up typed in themselves (opt-in with a required consent tick); nothing about children.
-- email: trimmed + lower-cased, UNIQUE; email_hash: keyed HMAC-SHA-256 (PLEDGE_HASH_SECRET, "events-email:" + email), UNIQUE.
-- lang: email language; src: closed vocabulary home | great-signal | pledge | direct | other; country: 'TR' | 'other' only;
-- send_hold: NULL = sendable, 'iys' = Türkiye, held until IYS_READY=true; created: UTC day (YYYY-MM-DD).
-- Unsubscribe deletes the row (POST /api/lists/unsubscribe, HMAC token). Retention (proposal): at the latest 31 Dec 2027.
CREATE TABLE IF NOT EXISTS events_list (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  email_hash TEXT NOT NULL UNIQUE,
  lang TEXT NOT NULL,
  src TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT 'other',
  send_hold TEXT,
  created TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_list_created ON events_list (created);
