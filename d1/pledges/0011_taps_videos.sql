-- Reminder tap counts + family video submissions (Kerem 3 Dec 2026). Website only, never the Kids app. Apply AFTER 0010 and
-- BEFORE the worker code: without this migration every /api/taps and /api/videos path answers 503 and nothing is stored.
--
-- taps: aggregate counter only. One row per (UTC day, event code, kind, page language) with a count, upserted +1 per tap on
-- "Add to my calendar" (cal-google | cal-ics) or "Remind me on WhatsApp" (wa-remind). No IP, no person, no per-tap row.
-- The per-network daily limit uses the existing pledge_rate table (own "taps:" key space, rows deleted after 24 h).
CREATE TABLE IF NOT EXISTS taps (
  day TEXT NOT NULL,
  event TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('cal-google', 'cal-ics', 'wa-remind')),
  lang TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, event, kind, lang)
);
-- videos: a grown-up (18+ tick) shares a LINK to a family video they posted (no file upload). Three required consents
-- (adult + own video, no children's faces, ROAMA Kids may use it with credit; withdraw any time via info@roama.tech).
-- url: https, <= 500 chars, host on the allow-list (Instagram, TikTok, YouTube, Facebook, Google Drive); country: ISO2 or
-- "none"; name: optional display name / handle (<= 60 chars, free text by design for the credit, admin only); email: trimmed +
-- lower-cased, for consent and contact ONLY: never added to any mailing list or marketing export (Türkiye and Canada too,
-- so no send_hold); email_hash: keyed HMAC-SHA-256 (PLEDGE_HASH_SECRET, "videos-email:" + email); src / utm_*: same
-- normalisation as the pledges; created: UTC day; status: new | selected | rejected | withdrawn; consent_version: the
-- wording date the person agreed to. Retention: until withdrawn (DELETE), at the latest 31 Dec 2027 (whole table deleted
-- from 1 Jan 2028 by the cron and on every request).
CREATE TABLE IF NOT EXISTS videos (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT 'none',
  name TEXT,
  email TEXT NOT NULL,
  email_hash TEXT NOT NULL,
  lang TEXT NOT NULL,
  src TEXT NOT NULL DEFAULT 'direct',
  utm_source TEXT NOT NULL DEFAULT 'none',
  utm_campaign TEXT NOT NULL DEFAULT 'none',
  created TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'selected', 'rejected', 'withdrawn')),
  consent_version TEXT NOT NULL DEFAULT '2026-12-03',
  UNIQUE (url, email_hash)
);
CREATE INDEX IF NOT EXISTS videos_created ON videos (created);
CREATE INDEX IF NOT EXISTS videos_email_hash ON videos (email_hash);
