CREATE TABLE prospects (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  role        TEXT NOT NULL,
  company     TEXT NOT NULL,
  source_text TEXT NOT NULL,
  source_url  TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
) STRICT;

CREATE TABLE angles (
  id          INTEGER PRIMARY KEY,
  prospect_id INTEGER NOT NULL REFERENCES prospects (id) ON DELETE CASCADE,
  origin      TEXT NOT NULL CHECK (origin IN ('ai', 'user')),
  point       TEXT NOT NULL,
  why         TEXT NOT NULL DEFAULT '',
  quote       TEXT NOT NULL DEFAULT '',
  chosen      INTEGER NOT NULL DEFAULT 0 CHECK (chosen IN (0, 1)),
  -- Everything Claude suggests must carry its proof.
  CHECK (origin = 'user' OR quote <> '')
) STRICT;

CREATE UNIQUE INDEX one_chosen_angle ON angles (prospect_id) WHERE chosen = 1;
CREATE INDEX angles_by_prospect ON angles (prospect_id);
