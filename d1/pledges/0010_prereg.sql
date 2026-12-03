-- Monthly event pre-registration (The World's Minute Day, Kerem 3 Dec 2026; first event: The Great Hug, 21 January 2027,
-- code great-hug-2027-01). Website only, never the Kids app. Apply BEFORE the worker code: POST /api/hosts now writes
-- hosts.event and every /api/prereg* path reads the prereg table (without this migration they answer 503, nothing stored).
-- One row per (event, email address) the grown-up typed in themselves (18+ consent tick); nothing about children, no IP,
-- no cookie, no timestamp beyond the UTC day.
-- event: ^[a-z0-9]+(-[a-z0-9]+)*-20YY-MM$ (<= 48 chars); email: trimmed + lower-cased; email_hash: keyed HMAC-SHA-256
-- (PLEDGE_HASH_SECRET, "prereg-email:" + email), UNIQUE per event; lang: page language; country: the country the person
-- chose (ISO 3166-1 alpha-2 or "none"); role: family | institution; src: closed vocabulary (+ ad-/lead- codes) else
-- other/direct; utm_source/utm_campaign: normalised like pledge_utm ("none"/"other"); cf_country: 'TR' | 'CA' | 'other'
-- only (Cloudflare edge country bucket, the real country is never stored); send_hold: NULL = sendable, 'iys' = Türkiye
-- (held until IYS_READY=true), 'casl' = Canada (held, no switch yet); created: UTC day (YYYY-MM-DD).
-- Unsubscribe (POST /api/lists/unsubscribe, list=prereg, HMAC token over list + email) deletes the address from EVERY
-- event. Retention: until unsubscribe, at the latest 31 Dec 2027 (whole table deleted from 1 Jan 2028 by the cron).
CREATE TABLE IF NOT EXISTS prereg (
  id TEXT PRIMARY KEY,
  event TEXT NOT NULL,
  email TEXT NOT NULL,
  email_hash TEXT NOT NULL,
  lang TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT 'none',
  role TEXT NOT NULL CHECK (role IN ('family', 'institution')),
  src TEXT NOT NULL,
  utm_source TEXT NOT NULL DEFAULT 'none',
  utm_campaign TEXT NOT NULL DEFAULT 'none',
  cf_country TEXT NOT NULL DEFAULT 'other' CHECK (cf_country IN ('TR', 'CA', 'other')),
  send_hold TEXT,
  created TEXT NOT NULL,
  UNIQUE (event, email_hash)
);
CREATE INDEX IF NOT EXISTS prereg_event_created ON prereg (event, created);
CREATE INDEX IF NOT EXISTS prereg_email_hash ON prereg (email_hash);
-- Host form per event (Kerem 3 Dec): which event an institution offers to host. NULL on older rows = The Great Signal
-- (great-signal-2026-12), the only event before this migration; the worker writes great-signal-2026-12 when POST /api/hosts
-- has no event, so the existing host-kit flow is unchanged.
ALTER TABLE hosts ADD COLUMN event TEXT;
