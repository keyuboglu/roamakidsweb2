-- Website lists, Türkiye rule (Kerem 1 Dec 2026). Apply AFTER 0006 and BEFORE deploying the code (the INSERT names send_hold).
-- İYS (the Turkish commercial e-message registry) registration is pending: sign-ups from Türkiye are now STORED with the consent
-- but flagged send_hold = 'iys'. They are never exported for sending until the worker env flag IYS_READY is "true".
-- send_hold: NULL = sendable, 'iys' = held for İYS. Existing rows are kept unchanged: older Türkiye rows have email NULL
-- (counted only) and stay counted only; every other existing row stays sendable (send_hold NULL).
ALTER TABLE grownups ADD COLUMN send_hold TEXT;
