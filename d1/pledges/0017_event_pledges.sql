-- The World's Minute Day, every month (Kerem 23 Dec 2026): "We're in" pledges counted per event month. Additive only; the
-- December 2026 tables (0001, 0003, 0009, 0014) stay as they are. Apply BEFORE the worker code: without it a pledge for a
-- monthly event answers 503 and nothing is stored (the December paths are unchanged).
-- Same privacy level as before: aggregate counters only, no pledge row, no IP, no time beyond the UTC day, no free text.
-- month: YYYY-MM of the event code ("great-hug-2027-01" -> "2027-01"): one Minute Day per month, on the 21st, so a name that
-- is given or changed later never splits a count. bucket: 'all' | ISO2 or 'none' | page language | normalised src |
-- catalogue city id (lib/light-cities.json).
CREATE TABLE IF NOT EXISTS event_pledge_counts (
  month TEXT NOT NULL,
  dimension TEXT NOT NULL CHECK (dimension IN ('total', 'country', 'lang', 'src', 'city')),
  bucket TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (month, dimension, bucket)
);
CREATE TABLE IF NOT EXISTS event_pledge_utm (
  month TEXT NOT NULL,
  day TEXT NOT NULL,
  utm_source TEXT NOT NULL,
  utm_campaign TEXT NOT NULL,
  country TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (month, day, utm_source, utm_campaign, country)
);
CREATE TABLE IF NOT EXISTS event_pledge_updated (month TEXT PRIMARY KEY, updated TEXT NOT NULL);
-- The result of a finished event, written ONCE by the daily cron after the last 6 PM on Earth and never changed again
-- (lib/event-results.ts). data: JSON with counts only (no email, name or address). No row = no data (not zero).
CREATE TABLE IF NOT EXISTS event_results (
  month TEXT PRIMARY KEY,
  closed TEXT NOT NULL,
  data TEXT NOT NULL
);
