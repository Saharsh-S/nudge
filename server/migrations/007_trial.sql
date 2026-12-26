-- Final text and sent timestamp saved when the user marks a draft as sent.
ALTER TABLE drafts ADD COLUMN final_subject TEXT NOT NULL DEFAULT '';
ALTER TABLE drafts ADD COLUMN final_body TEXT NOT NULL DEFAULT '';
ALTER TABLE drafts ADD COLUMN sent_at TEXT;

-- Outreach events. Spec 11 records 'sent'; later specs add reply/booking/outcome events.
CREATE TABLE events (
  id             INTEGER PRIMARY KEY,
  prospect_id    INTEGER NOT NULL REFERENCES prospects (id) ON DELETE CASCADE,
  draft_id       INTEGER REFERENCES drafts (id) ON DELETE SET NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('sent', 'replied', 'booked', 'met', 'declined', 'closed')),
  channel        TEXT NOT NULL CHECK (channel IN ('email', 'linkedin_note', 'linkedin_message')),
  final_subject  TEXT NOT NULL DEFAULT '',
  final_body     TEXT NOT NULL DEFAULT '',
  active_seconds INTEGER NOT NULL DEFAULT 0 CHECK (active_seconds >= 0),
  rating         TEXT CHECK (rating IN ('sounds_like_me', 'close', 'not_me')),
  reasons        TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(reasons)),
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
) STRICT;

CREATE INDEX events_by_draft ON events (draft_id);
CREATE INDEX events_by_kind ON events (kind, created_at DESC);

-- Token counts only (never message text) for estimating API cost during the trial.
CREATE TABLE ai_usage (
  id            INTEGER PRIMARY KEY,
  provider      TEXT NOT NULL,
  model         TEXT NOT NULL,
  task          TEXT NOT NULL,
  input_tokens  INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
) STRICT;
