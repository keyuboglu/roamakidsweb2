-- "ROAMA for grown-ups" waitlist (roama.tech/grown-ups, Kerem 1 Dec 2026). Website only, never the Kids app.
-- One row per email address the grown-up typed in themselves (opt-in with a required consent tick); nothing about children.
-- email: trimmed + lower-cased, UNIQUE (a repeat sign-up is ignored and answered with the same success, no enumeration).
-- lang: page language; src: closed vocabulary home | great-signal | direct | other; created: UTC day (YYYY-MM-DD).
-- Used only to write ONCE when ROAMA for grown-ups opens. Deletion on request: DELETE /api/admin/grownups?email=...
-- Retention (proposal, Kerem decides): deleted after that one email, at the latest 31 Dec 2027 (lib/grownups.ts GROWNUPS_DELETE_AT).
CREATE TABLE IF NOT EXISTS grownups (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  lang TEXT NOT NULL,
  src TEXT NOT NULL,
  created TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS grownups_created ON grownups (created);
