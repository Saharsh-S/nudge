-- Spec 16. Reasons for people saved for later are found in the background, and picked up again after a restart.
ALTER TABLE prospects ADD COLUMN prep TEXT NOT NULL DEFAULT 'ready' CHECK (prep IN ('ready', 'pending', 'failed'));
ALTER TABLE prospects ADD COLUMN prep_problem TEXT NOT NULL DEFAULT '';
ALTER TABLE prospects ADD COLUMN saved_for_later INTEGER NOT NULL DEFAULT 0 CHECK (saved_for_later IN (0, 1));

-- Everything else about the queue is worked out from what's saved. These are the user's exceptions.
CREATE TABLE queue_marks (
  id          INTEGER PRIMARY KEY,
  prospect_id INTEGER NOT NULL REFERENCES prospects (id) ON DELETE CASCADE,
  -- 'later' hides them for one day. 'dismiss' means there's no need to write, until they reply again.
  kind        TEXT NOT NULL CHECK (kind IN ('later', 'dismiss')),
  day         TEXT NOT NULL,
  created_at  TEXT NOT NULL
) STRICT;
CREATE INDEX queue_marks_by_prospect ON queue_marks (prospect_id);
