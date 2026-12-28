-- Spec 17: writing rules suggested from repeated edits. Only active ones are used.
CREATE TABLE rules (
  id         INTEGER PRIMARY KEY,
  section    TEXT NOT NULL CHECK (section IN ('overall', 'sentences', 'vocabulary', 'openings', 'asks', 'avoid')),
  -- Null means everywhere.
  channel    TEXT CHECK (channel IN ('email', 'linkedin_note', 'linkedin_message')),
  text       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'active', 'off', 'rejected')),
  created_at TEXT NOT NULL
) STRICT;

-- The edits behind each rule. Deleting a person also deletes their words from here.
CREATE TABLE rule_examples (
  id       INTEGER PRIMARY KEY,
  rule_id  INTEGER NOT NULL REFERENCES rules (id) ON DELETE CASCADE,
  event_id INTEGER NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  before   TEXT NOT NULL,
  after    TEXT NOT NULL,
  UNIQUE (rule_id, event_id)
) STRICT;
CREATE INDEX rule_examples_by_event ON rule_examples (event_id);

-- The writing sample made from a sent message, if any.
ALTER TABLE events ADD COLUMN sample_id INTEGER REFERENCES samples (id) ON DELETE SET NULL;
