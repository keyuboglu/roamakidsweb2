-- "The world glows a little more each month" (Kerem brief 5 Dec 2026). Additive only.
--
-- pledge_counts_month: the same aggregate counters as pledge_counts / pledge_city, per UTC month ("YYYY-MM").
--   dimension 'country' = ISO2 code (never 'none'), 'city' = catalogue id (lib/light-cities.json). No pledge row, no IP,
--   no time per pledge. Public read (GET /api/glows): per month only the codes / ids with count >= 3 (privacy floor), never a
--   number. The worker writes this table OUTSIDE the main pledge batch, so a worker deployed before this migration still
--   counts every pledge.
CREATE TABLE IF NOT EXISTS pledge_counts_month (
  month TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
  dimension TEXT NOT NULL CHECK (dimension IN ('country', 'city')),
  bucket TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (month, dimension, bucket)
);
-- Every pledge made before this migration counts as December 2026 (Kerem 5 Dec). MAX() keeps this idempotent and safe in
-- either deploy order during December: rows the new worker already wrote this month are never lowered.
INSERT INTO pledge_counts_month (month, dimension, bucket, count)
  SELECT '2026-12', 'country', bucket, count FROM pledge_counts WHERE dimension = 'country' AND bucket <> 'none' AND count > 0
  ON CONFLICT(month, dimension, bucket) DO UPDATE SET count = MAX(pledge_counts_month.count, excluded.count);
INSERT INTO pledge_counts_month (month, dimension, bucket, count)
  SELECT '2026-12', 'city', city_id, count FROM pledge_city WHERE count > 0
  ON CONFLICT(month, dimension, bucket) DO UPDATE SET count = MAX(pledge_counts_month.count, excluded.count);

-- "Leave one line": an optional line (<= 120 characters) sent with a pledge. Website only, grown-ups only.
-- Stored with the UTC month, the page language and the pledge's own optional country / catalogue city only: no IP, no time,
-- no name, no link to the pledge counters. Every line starts as 'pending'; only an admin can set 'approved' (public) or
-- 'rejected'. Lines the automatic filter rejects (names, email, phone, links, @, #, profanity / hate lists) are never stored.
CREATE TABLE IF NOT EXISTS glow_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  month TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
  text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 120),
  lang TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT 'none',
  city TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected'))
);
CREATE INDEX IF NOT EXISTS glow_lines_status_month ON glow_lines (status, month);
