-- "ROAMA for grown-ups" waitlist v2 (Kerem 1 Dec 2026 evening brief). Apply AFTER 0005_grownups.sql and BEFORE deploying the code.
-- - marketing: separate, optional, unchecked-by-default consent for news (0/1). The required consent for the ONE "it opened"
--   email is unchanged (the POST is refused without it).
-- - country: 'TR' or 'other' only (from Cloudflare request.cf.country). Visitors from Türkiye are never emailed, only counted:
--   for them email is NULL (the address is NOT stored); only email_hash is kept, for de-duplication.
-- - email_hash: keyed HMAC-SHA-256 (worker secret PLEDGE_HASH_SECRET, "grownups-email:" + normalised email), UNIQUE for every row,
--   so a repeat sign-up is ignored whichever country it comes from.
-- SQLite cannot relax NOT NULL in place: the table is rebuilt (it is empty in production when 0005 + 0006 are applied together).
CREATE TABLE IF NOT EXISTS grownups_v2 (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  email_hash TEXT NOT NULL UNIQUE,
  lang TEXT NOT NULL,
  src TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT 'other',
  marketing INTEGER NOT NULL DEFAULT 0,
  created TEXT NOT NULL
);
INSERT INTO grownups_v2 (id, email, email_hash, lang, src, country, marketing, created)
  SELECT id, email, 'pre0006:' || id, lang, src, 'other', 0, created FROM grownups;
DROP TABLE grownups;
ALTER TABLE grownups_v2 RENAME TO grownups;
CREATE INDEX IF NOT EXISTS grownups_created ON grownups (created);
