CREATE TABLE profiles (
  id          INTEGER PRIMARY KEY,
  status      TEXT NOT NULL CHECK (status IN ('draft', 'active', 'archived')),
  traits      TEXT NOT NULL CHECK (json_valid(traits)),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  approved_at TEXT
) STRICT;

-- At most one profile waiting for review, and one in use.
CREATE UNIQUE INDEX one_draft_and_one_active ON profiles (status) WHERE status <> 'archived';
