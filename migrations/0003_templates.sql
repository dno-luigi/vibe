-- The template library: pages contributed back as structure, and the ledger that
-- pays the people who contributed them.

CREATE TABLE IF NOT EXISTS templates (
  id             TEXT PRIMARY KEY,
  created_at     TEXT NOT NULL,
  archetype      TEXT NOT NULL DEFAULT 'landing',
  vibe           TEXT NOT NULL DEFAULT '',
  structure_hash TEXT NOT NULL UNIQUE,
  tokens         TEXT NOT NULL DEFAULT '{}',
  css            TEXT NOT NULL DEFAULT '',
  layout         TEXT NOT NULL DEFAULT '',
  quality        REAL NOT NULL DEFAULT 0,
  uses           INTEGER NOT NULL DEFAULT 0,
  status         TEXT NOT NULL DEFAULT 'active',
  contributor_id TEXT
);

CREATE INDEX IF NOT EXISTS templates_list ON templates (status, archetype, quality);
CREATE INDEX IF NOT EXISTS templates_contributor ON templates (contributor_id);

CREATE TABLE IF NOT EXISTS contributors (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL UNIQUE,
  display_name  TEXT NOT NULL DEFAULT '',
  credit_line   INTEGER NOT NULL DEFAULT 1,
  tax_status    TEXT NOT NULL DEFAULT 'none',
  balance_cents INTEGER NOT NULL DEFAULT 0,
  terms_version TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS template_uses (
  id          TEXT PRIMARY KEY,
  template_id TEXT NOT NULL,
  user_id     TEXT,
  paid        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS template_uses_template ON template_uses (template_id, created_at);

CREATE TABLE IF NOT EXISTS credit_ledger (
  id             TEXT PRIMARY KEY,
  contributor_id TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  kind           TEXT NOT NULL,
  cents          INTEGER NOT NULL,
  note           TEXT
);

CREATE INDEX IF NOT EXISTS credit_ledger_contributor ON credit_ledger (contributor_id, created_at);

CREATE TABLE IF NOT EXISTS royalty_events (
  id             TEXT PRIMARY KEY,
  created_at     TEXT NOT NULL,
  month          TEXT NOT NULL,
  template_id    TEXT NOT NULL,
  contributor_id TEXT NOT NULL,
  paying_user_id TEXT NOT NULL,
  gross_cents    INTEGER NOT NULL DEFAULT 0,
  share_cents    INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS royalty_month ON royalty_events (month, contributor_id);
