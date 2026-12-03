-- Share card taps (Kerem 3 Dec evening): allow kind 'card-share' and 'card-wa'. SQLite cannot alter a CHECK, so the table is
-- rebuilt and the existing aggregate rows are copied. Apply BEFORE the worker that accepts the new kinds.
CREATE TABLE taps_new (
  day TEXT NOT NULL,
  event TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('cal-google', 'cal-ics', 'wa-remind', 'card-share', 'card-wa')),
  lang TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, event, kind, lang)
);
INSERT INTO taps_new (day, event, kind, lang, count) SELECT day, event, kind, lang, count FROM taps;
DROP TABLE taps;
ALTER TABLE taps_new RENAME TO taps;
