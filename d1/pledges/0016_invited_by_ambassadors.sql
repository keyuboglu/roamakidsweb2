-- The Great Hug, 21 January 2027 (Kerem 23 Dec 2026). Apply BEFORE the worker code: POST /api/hosts writes hosts.invited_by.
-- hosts.invited_by: another host's invite code (without "lead-"), typed or taken from ?src=lead-<code>; optional.
-- invited_by_status: 'verified' (the code belongs to a registered host) or 'unverified' (unknown code, kept, never refused).
ALTER TABLE hosts ADD COLUMN invited_by TEXT;
ALTER TABLE hosts ADD COLUMN invited_by_status TEXT CHECK (invited_by_status IN ('verified', 'unverified'));

-- Ambassador applications (/events, lib/ambassadors.ts). Adults only; no name, no child data, no IP, no time beyond the UTC day.
-- The endpoint answers 404 until AMBASSADORS_ENABLED="true" (production: only after Kerem approves the privacy text).
-- email: only to answer the application. marketing: separate, optional, off by default; send_hold: as in prereg ('iys', 'casl').
-- code: EL-<country>-<number>, the number counts per country and is never reused (ambassador_seq keeps no personal data).
CREATE TABLE IF NOT EXISTS ambassadors (
  code TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('ambassador', 'captain')),
  country TEXT NOT NULL,
  city TEXT NOT NULL,
  email TEXT NOT NULL,
  lang TEXT NOT NULL,
  marketing INTEGER NOT NULL DEFAULT 0,
  send_hold TEXT,
  status TEXT NOT NULL DEFAULT 'in_review' CHECK (status IN ('in_review', 'approved', 'rejected')),
  created TEXT NOT NULL,
  reviewed TEXT
);
CREATE INDEX IF NOT EXISTS ambassadors_email ON ambassadors (email);
CREATE TABLE IF NOT EXISTS ambassador_seq (country TEXT PRIMARY KEY, n INTEGER NOT NULL);
