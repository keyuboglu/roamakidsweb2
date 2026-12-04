-- "Your light" (Kerem brief 4 Dec 2026): pledges per catalogue city. Additive only; pledges stay aggregate counters
-- (no pledge row, no IP, no raw cf.city, no coordinates, no free text). city_id is an id from lib/light-cities.json
-- (a copy of roama.tech's src/config/light-cities.json); unknown ids are dropped by the worker before anything is written.
-- Public read (GET /api/pledges/map "cities"): only ids with count >= 3 (privacy floor); the count itself only when the
-- worker's PLEDGE_CITY_COUNTS=1 (default off). The worker writes this table OUTSIDE the main pledge batch, so a worker
-- deployed before this migration still counts every pledge (the city is then simply not counted).
CREATE TABLE IF NOT EXISTS pledge_city (
  city_id TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0
);
