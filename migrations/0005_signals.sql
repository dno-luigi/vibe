-- The fraud signals. A new address, a new email and a cleared cookie are all
-- free; the page someone generated is not. Its design is a signature that
-- survives every one of those, so the same person coming back is recognisable
-- even when nothing else about them is.
--
-- These signatures are internal. No endpoint returns them, and they exist to
-- stop free pages being farmed by the same person under new accounts.

ALTER TABLE ai_usage ADD COLUMN subnet TEXT;
ALTER TABLE ai_usage ADD COLUMN asn TEXT;
ALTER TABLE ai_usage ADD COLUMN device_hash TEXT;
ALTER TABLE ai_usage ADD COLUMN proxy INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS ai_usage_subnet ON ai_usage (day, subnet);

ALTER TABLE templates ADD COLUMN style_sig TEXT;
ALTER TABLE templates ADD COLUMN palette_sig TEXT;
ALTER TABLE templates ADD COLUMN prompt_sig TEXT;
ALTER TABLE templates ADD COLUMN seen INTEGER NOT NULL DEFAULT 1;
ALTER TABLE templates ADD COLUMN credit_mode TEXT NOT NULL DEFAULT 'named';

ALTER TABLE template_uses ADD COLUMN variant_hash TEXT;

-- Templates captured before this migration hold raw page CSS: exact colours,
-- original class names, the contributor's own choices verbatim. That cannot be
-- made safe after the fact, so those rows are dropped rather than served.
DELETE FROM templates WHERE style_sig IS NULL;

CREATE TABLE IF NOT EXISTS generation_signals (
  id          TEXT PRIMARY KEY,
  created_at  TEXT NOT NULL,
  day         TEXT NOT NULL,
  month       TEXT NOT NULL,
  user_id     TEXT,
  tier        TEXT NOT NULL DEFAULT 'free',
  ip_hash     TEXT,
  subnet      TEXT,
  asn         TEXT,
  country     TEXT,
  device_hash TEXT,
  proxy       INTEGER NOT NULL DEFAULT 0,
  prompt_sig  TEXT,
  style_sig   TEXT,
  palette_sig TEXT,
  template_id TEXT
);

CREATE INDEX IF NOT EXISTS generation_signals_prompt ON generation_signals (prompt_sig, created_at);
CREATE INDEX IF NOT EXISTS generation_signals_style ON generation_signals (style_sig, created_at);
CREATE INDEX IF NOT EXISTS generation_signals_palette ON generation_signals (palette_sig, created_at);
CREATE INDEX IF NOT EXISTS generation_signals_user ON generation_signals (user_id, created_at);
CREATE INDEX IF NOT EXISTS generation_signals_day ON generation_signals (day, subnet);
