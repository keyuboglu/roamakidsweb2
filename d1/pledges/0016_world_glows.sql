-- "Leave one line" (Kerem brief 5 Dec 2026, scope narrowed 5 Dec evening). Additive only. Website only, grown-ups only.
-- An optional line (<= 120 characters) sent with a pledge. Stored with the UTC month, the page language and the pledge's own
-- optional country / catalogue city only: no IP, no time, no name, no link to the pledge counters. The worker refuses lines
-- with links, emails or phone numbers before anything is stored. EVERY stored line starts as 'pending' and is never shown
-- until a person (Kerem or Melisa) approves it in /admin/lines; 'rejected' lines are never shown.
-- Monthly lights need no new table: they come from the existing pledge_daily counters (migration 0003), per UTC month.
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
