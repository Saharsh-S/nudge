-- Spec 13: Optional prospect email and send-handoff confirmation state.
ALTER TABLE prospects ADD COLUMN email TEXT NOT NULL DEFAULT '';
ALTER TABLE drafts ADD COLUMN handed_off_at TEXT;
ALTER TABLE drafts ADD COLUMN handed_off_via TEXT NOT NULL DEFAULT '';
