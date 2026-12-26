CREATE TABLE drafts (
  id          INTEGER PRIMARY KEY,
  prospect_id INTEGER NOT NULL REFERENCES prospects (id) ON DELETE CASCADE,
  angle_id    INTEGER REFERENCES angles (id) ON DELETE SET NULL,
  channel     TEXT NOT NULL CHECK (channel IN ('email', 'linkedin_note', 'linkedin_message')),
  kind        TEXT NOT NULL DEFAULT 'first' CHECK (kind IN ('first', 'follow_up', 'reply', 'thank_you')),
  subject     TEXT NOT NULL DEFAULT '',
  body        TEXT NOT NULL,
  -- Whether the user has changed it since Claude wrote it.
  edited      INTEGER NOT NULL DEFAULT 0 CHECK (edited IN (0, 1)),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (prospect_id, channel, kind)
) STRICT;

CREATE INDEX drafts_by_angle ON drafts (angle_id);
