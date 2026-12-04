-- "Invite 3 families" nomination chain (Kerem brief 5 Dec 2026). Additive only.
-- code = a random invite code made in the inviter's browser ("inv-" + 10 base32 characters, kept only in that browser).
-- count = how many pledges came in through that code. No IP, no time per join, no link to any pledge.
-- Public read (GET /api/invites?codes=...): at most 3 codes, booleans only (joined or not), never the count.
-- The worker writes this table OUTSIDE the main pledge batch, so a worker deployed before this migration still counts
-- every pledge (the invite join is then simply not recorded).
CREATE TABLE IF NOT EXISTS invite_joins (code TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0);
