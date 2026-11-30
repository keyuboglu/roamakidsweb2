-- The Great Signal "We're hosting too" (brief §7). Organisations only (no child data).
-- contact_email is never public; used only for one thank-you; deleted on 31 January 2027 (Kerem, 30 Nov 2026) by the
-- daily cron and on every host request after that date (contact_email set to NULL, contact_deleted = 1).
CREATE TABLE IF NOT EXISTS hosts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('school', 'library', 'municipality', 'club', 'other')),
  city TEXT NOT NULL,
  country TEXT NOT NULL,
  website TEXT,
  contact_email TEXT,
  contact_deleted INTEGER NOT NULL DEFAULT 0,
  lang TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_day TEXT NOT NULL,
  reviewed_day TEXT
);
CREATE INDEX IF NOT EXISTS hosts_status ON hosts (status);
