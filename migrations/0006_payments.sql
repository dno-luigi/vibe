-- The wallet was more machinery than the job needed. Paying is a person sending
-- money on Cash App or Chime and the owner marking it received; the plan then
-- runs for a month from that day. So the balances, the ledger and the top-up
-- claims go, and one payments log replaces them.

DROP TABLE IF EXISTS wallets;
DROP TABLE IF EXISTS wallet_ledger;
DROP TABLE IF EXISTS topups;

CREATE TABLE IF NOT EXISTS payments (
  id           TEXT PRIMARY KEY,
  created_at   TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  plan         TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  method       TEXT NOT NULL,
  reference    TEXT NOT NULL DEFAULT '',
  note         TEXT,
  status       TEXT NOT NULL DEFAULT 'pending',
  paid_at      TEXT
);

CREATE INDEX IF NOT EXISTS payments_status ON payments (status, created_at);
CREATE INDEX IF NOT EXISTS payments_user ON payments (user_id, created_at);
