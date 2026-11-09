-- Money without a payment processor: a balance per account, topped up on Cash
-- App or Chime and confirmed by hand, then spent on a price stored right here.
--
-- Nothing in this file talks to a card network. The owner sees the transfer
-- arrive, confirms it with the admin key, and the wallet is credited.

ALTER TABLE users ADD COLUMN plan_expires_at TEXT;

-- The fixed amounts. Change a price with one UPDATE, or POST /api/billing/prices;
-- a plan that is not active cannot be bought.
CREATE TABLE IF NOT EXISTS plan_prices (
  plan          TEXT PRIMARY KEY,
  price_cents   INTEGER NOT NULL,
  period_months INTEGER NOT NULL DEFAULT 1,
  active        INTEGER NOT NULL DEFAULT 1,
  updated_at    TEXT NOT NULL
);

INSERT OR IGNORE INTO plan_prices (plan, price_cents, period_months, active, updated_at)
  VALUES ('starter', 0, 1, 1, '2026-11-07T00:00:00.000Z');
INSERT OR IGNORE INTO plan_prices (plan, price_cents, period_months, active, updated_at)
  VALUES ('pro', 1900, 1, 1, '2026-11-07T00:00:00.000Z');

CREATE TABLE IF NOT EXISTS wallets (
  user_id       TEXT PRIMARY KEY,
  balance_cents INTEGER NOT NULL DEFAULT 0,
  updated_at    TEXT NOT NULL
);

-- A top-up is a claim that money was sent. `code` is the reference the buyer
-- puts in the payment note so the transfer can be matched to this row.
CREATE TABLE IF NOT EXISTS topups (
  id           TEXT PRIMARY KEY,
  created_at   TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  method       TEXT NOT NULL,
  code         TEXT NOT NULL,
  reference    TEXT NOT NULL DEFAULT '',
  note         TEXT,
  status       TEXT NOT NULL DEFAULT 'pending',
  decision_at  TEXT
);

CREATE INDEX IF NOT EXISTS topups_status ON topups (status, created_at);
CREATE INDEX IF NOT EXISTS topups_user ON topups (user_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS topups_code ON topups (code);

-- Every movement of money, with the balance it produced, so a balance is always
-- the sum of its rows rather than a number someone typed.
CREATE TABLE IF NOT EXISTS wallet_ledger (
  id            TEXT PRIMARY KEY,
  created_at    TEXT NOT NULL,
  user_id       TEXT NOT NULL,
  kind          TEXT NOT NULL,
  cents         INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  ref           TEXT,
  note          TEXT
);

CREATE INDEX IF NOT EXISTS wallet_ledger_user ON wallet_ledger (user_id, created_at);
CREATE INDEX IF NOT EXISTS wallet_ledger_kind ON wallet_ledger (kind, created_at);

-- Money going out to contributors, by the same two channels it came in on.
CREATE TABLE IF NOT EXISTS payouts (
  id          TEXT PRIMARY KEY,
  created_at  TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  cents       INTEGER NOT NULL,
  method      TEXT NOT NULL,
  destination TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'queued',
  note        TEXT,
  sent_at     TEXT
);

CREATE INDEX IF NOT EXISTS payouts_status ON payouts (status, created_at);
