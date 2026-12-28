-- Spec 15. A person can now get more than one follow-up, reply or thank-you in the same channel, so
-- the drafts table is rebuilt to number them. migrate() turns foreign keys off while this runs.
CREATE TABLE drafts_new (
  id             INTEGER PRIMARY KEY,
  prospect_id    INTEGER NOT NULL REFERENCES prospects (id) ON DELETE CASCADE,
  angle_id       INTEGER REFERENCES angles (id) ON DELETE SET NULL,
  channel        TEXT NOT NULL CHECK (channel IN ('email', 'linkedin_note', 'linkedin_message')),
  kind           TEXT NOT NULL DEFAULT 'first' CHECK (kind IN ('first', 'follow_up', 'reply', 'thank_you')),
  -- 1 for the first message of its kind, 2 for the next...
  round          INTEGER NOT NULL DEFAULT 1 CHECK (round >= 1),
  subject        TEXT NOT NULL DEFAULT '',
  body           TEXT NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  version_id     INTEGER REFERENCES draft_versions (id) ON DELETE SET NULL,
  active_seconds INTEGER NOT NULL DEFAULT 0,
  final_subject  TEXT NOT NULL DEFAULT '',
  final_body     TEXT NOT NULL DEFAULT '',
  sent_at        TEXT,
  handed_off_at  TEXT,
  handed_off_via TEXT NOT NULL DEFAULT '',
  UNIQUE (prospect_id, channel, kind, round)
) STRICT;
INSERT INTO drafts_new (id, prospect_id, angle_id, channel, kind, subject, body, created_at, updated_at, version_id,
                        active_seconds, final_subject, final_body, sent_at, handed_off_at, handed_off_via)
SELECT id, prospect_id, angle_id, channel, kind, subject, body, created_at, updated_at, version_id,
       active_seconds, final_subject, final_body, sent_at, handed_off_at, handed_off_via
FROM drafts;
DROP TABLE drafts;
ALTER TABLE drafts_new RENAME TO drafts;
CREATE INDEX drafts_by_angle ON drafts (angle_id);

-- What was sent. Kept here too, because a draft can be deleted after it's sent.
ALTER TABLE events ADD COLUMN draft_kind TEXT NOT NULL DEFAULT 'first'
  CHECK (draft_kind IN ('first', 'follow_up', 'reply', 'thank_you'));

-- Replies the user pasted, and what they typed about a chat.
CREATE TABLE notes (
  id          INTEGER PRIMARY KEY,
  prospect_id INTEGER NOT NULL REFERENCES prospects (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('reply', 'chat')),
  text        TEXT NOT NULL,
  -- The stage change saved with it, if any. Undoing that removes this too.
  event_id    INTEGER REFERENCES events (id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL
) STRICT;
CREATE INDEX notes_by_prospect ON notes (prospect_id);
CREATE INDEX notes_by_event ON notes (event_id);

-- Due dates come from the last message sent. These move them.
CREATE TABLE follow_up_actions (
  id          INTEGER PRIMARY KEY,
  prospect_id INTEGER NOT NULL REFERENCES prospects (id) ON DELETE CASCADE,
  -- The sent message it applies to.
  event_id    INTEGER NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('snooze', 'skip')),
  -- A date for a snooze.
  until       TEXT,
  created_at  TEXT NOT NULL,
  CHECK ((kind = 'snooze') = (until IS NOT NULL))
) STRICT;
CREATE INDEX follow_up_actions_by_prospect ON follow_up_actions (prospect_id);
CREATE INDEX follow_up_actions_by_event ON follow_up_actions (event_id);
