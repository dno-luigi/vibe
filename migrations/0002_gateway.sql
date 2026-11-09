-- The gateway: which plan an account is on, and one row per model attempt.

ALTER TABLE users ADD COLUMN plan TEXT NOT NULL DEFAULT 'starter';

CREATE TABLE IF NOT EXISTS ai_events (
  id                TEXT PRIMARY KEY,
  created_at        TEXT NOT NULL,
  day               TEXT NOT NULL,
  month             TEXT NOT NULL,
  ip_hash           TEXT,
  user_id           TEXT,
  tier              TEXT NOT NULL,
  provider          TEXT NOT NULL,
  model             TEXT NOT NULL,
  prompt_tokens     INTEGER,
  completion_tokens INTEGER,
  cost_usd          REAL,
  ms                INTEGER,
  ok                INTEGER NOT NULL DEFAULT 0,
  error             TEXT
);

CREATE INDEX IF NOT EXISTS ai_events_month ON ai_events (month, user_id, ok);
CREATE INDEX IF NOT EXISTS ai_events_day ON ai_events (day, tier);
CREATE INDEX IF NOT EXISTS ai_events_model ON ai_events (model, created_at);
