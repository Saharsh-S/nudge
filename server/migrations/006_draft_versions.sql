CREATE TABLE draft_versions (
  id          INTEGER PRIMARY KEY,
  draft_id    INTEGER NOT NULL REFERENCES drafts (id) ON DELETE CASCADE,
  author      TEXT NOT NULL CHECK (author IN ('ai', 'user')),
  -- What the user asked for, if anything.
  instruction TEXT NOT NULL DEFAULT '',
  subject     TEXT NOT NULL,
  body        TEXT NOT NULL,
  -- Which parts are the user's own words.
  kept        TEXT NOT NULL CHECK (json_valid(kept)),
  -- Whether the user stopped it before it was finished.
  stopped     INTEGER NOT NULL DEFAULT 0 CHECK (stopped IN (0, 1)),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
) STRICT;

CREATE INDEX versions_by_draft ON draft_versions (draft_id);

-- Which words were typed in older edited drafts wasn't recorded, so all of them count as the user's.
INSERT INTO draft_versions (draft_id, author, subject, body, kept)
SELECT id, iif(edited, 'user', 'ai'), subject, body,
  iif(edited, '{"subject":true,"parts":null}', '{"subject":false,"parts":[]}')
FROM drafts;

-- The version the current text came from.
ALTER TABLE drafts ADD COLUMN version_id INTEGER REFERENCES draft_versions (id) ON DELETE SET NULL;
UPDATE drafts SET version_id = (SELECT id FROM draft_versions WHERE draft_id = drafts.id);
ALTER TABLE drafts ADD COLUMN active_seconds INTEGER NOT NULL DEFAULT 0;
-- Comparing with that version now shows whether something was edited.
ALTER TABLE drafts DROP COLUMN edited;
