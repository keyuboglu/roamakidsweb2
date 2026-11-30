-- Daily report (Kerem 30 Nov, brief item 1 = option B, no pixels): pledges per UTC day x source x country.
-- Aggregate counts only (no pledge rows, no IP, no free text); src is already normalised to the allow-list
-- (PLEDGE_SOURCES / SOURCE_PATTERNS, else "other"), country to ISO 3166-1 alpha-2 or "none". Admin read only.
CREATE TABLE IF NOT EXISTS pledge_daily (
  day TEXT NOT NULL,
  src TEXT NOT NULL,
  country TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, src, country)
);
