-- UTM report (Kerem 2 Dec 2026): pledges per UTC day x utm_source x utm_campaign x country. Apply BEFORE the worker code
-- (recordPledge writes this table in the same batch as pledge_counts/pledge_daily; without it every pledge fails).
-- Aggregate counts only: no pledge row, no IP, no timestamp beyond the UTC day, no free text. utm_source/utm_campaign are
-- normalised by the worker (trimmed, lower-cased, at most 40 of [a-z0-9._-]; missing = "none", anything else = "other");
-- country is ISO 3166-1 alpha-2 or "none". Admin read only (GET /api/admin/pledges/utm), never in the public GETs.
CREATE TABLE IF NOT EXISTS pledge_utm (
  day TEXT NOT NULL,
  utm_source TEXT NOT NULL,
  utm_campaign TEXT NOT NULL,
  country TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, utm_source, utm_campaign, country)
);
