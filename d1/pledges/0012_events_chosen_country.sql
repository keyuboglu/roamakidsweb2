-- Events list (World's Minute Day form): the optional country the person picks (ISO2 or 'none'), Kerem 3 Dec 2026.
-- Apply BEFORE the worker that writes it (the INSERT names the column).
ALTER TABLE events_list ADD COLUMN chosen_country TEXT;
