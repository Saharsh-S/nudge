-- Spec 14: Tracker stage notes and Do not contact flag.
ALTER TABLE prospects ADD COLUMN do_not_contact INTEGER NOT NULL DEFAULT 0 CHECK (do_not_contact IN (0, 1));
ALTER TABLE events ADD COLUMN note TEXT NOT NULL DEFAULT '';
