-- What was found about someone on the public web. Nothing here is used until it's approved.
CREATE TABLE findings (
  id             INTEGER PRIMARY KEY,
  prospect_id    INTEGER NOT NULL REFERENCES prospects (id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('company_page', 'talk', 'article', 'paper', 'project')),
  url            TEXT NOT NULL CHECK (url LIKE 'https://%'),
  title          TEXT NOT NULL,
  -- As the page or the search gave it. Empty if neither did.
  date           TEXT NOT NULL DEFAULT '',
  quote          TEXT NOT NULL CHECK (quote <> ''),
  -- The words on the page that say who it's about.
  identity_quote TEXT NOT NULL DEFAULT '',
  -- 0 means the user has to confirm it's the same person.
  sure           INTEGER NOT NULL CHECK (sure IN (0, 1)),
  status         TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'approved', 'rejected')),
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (prospect_id, url, quote)
) STRICT;

-- Each time the web was searched, for the limit and the cost.
CREATE TABLE research_runs (
  id          INTEGER PRIMARY KEY,
  prospect_id INTEGER NOT NULL REFERENCES prospects (id) ON DELETE CASCADE,
  searches    INTEGER NOT NULL,
  dollars     REAL NOT NULL,
  -- 0 while it runs, and if it was stopped, when the real cost isn't known.
  finished    INTEGER NOT NULL CHECK (finished IN (0, 1)),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
) STRICT;

CREATE INDEX research_runs_by_prospect ON research_runs (prospect_id);
