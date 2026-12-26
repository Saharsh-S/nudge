ALTER TABLE drafts ADD COLUMN active_seconds INTEGER NOT NULL DEFAULT 0 CHECK (active_seconds >= 0);
ALTER TABLE drafts ADD COLUMN protected_lines TEXT NOT NULL DEFAULT '[]';
ALTER TABLE drafts ADD COLUMN current_version_id INTEGER;

CREATE TABLE draft_versions (
  id          INTEGER PRIMARY KEY,
  draft_id    INTEGER NOT NULL REFERENCES drafts (id) ON DELETE CASCADE,
  author      TEXT NOT NULL CHECK (author IN ('ai', 'user')),
  instruction TEXT NOT NULL DEFAULT '',
  subject     TEXT NOT NULL DEFAULT '',
  body        TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
) STRICT;

CREATE INDEX draft_versions_by_draft ON draft_versions (draft_id, id DESC);

-- Give any drafts from spec 08 an initial version so history and undo work straight away.
INSERT INTO draft_versions (draft_id, author, instruction, subject, body, created_at)
SELECT id, iif(edited = 1, 'user', 'ai'), '', subject, body, updated_at FROM drafts;

UPDATE drafts
SET current_version_id = (SELECT max(id) FROM draft_versions WHERE draft_id = drafts.id);
