# Taking money without a processor

How this project charges for a plan using only Cash App and Chime, and how to carry
the same wiring into another app (the exhibits/document builder). No Stripe, no card
details, no webhook, no ledger.

## The shape of it

One table, one decision:

1. A buyer is told the price and where to send it.
2. They send the money on Cash App or Chime.
3. The owner sees it in their own app history and marks it received.
4. That single decision sets `users.plan` and `users.plan_expires_at`.

There is no balance, no wallet and no top-up ledger. Money moves between two people
outside the system; the database only records what was asked for and what arrived.

## What the buyer touches

`GET /api/billing/methods` — **public, no auth**. Returns the prices for sale and the
handles to send money to. This is what lets the payment panel render before anyone
signs in.

```json
{
  "prices": [{ "plan": "pro", "price_cents": 1900, "period_months": 1 }],
  "methods": [{ "id": "cashapp", "name": "Cash App", "handle": "$nspiredcc" }],
  "min_cents": 2500
}
```

`min_cents` is the contributor cash-payout minimum. It is not a buyer price.

`POST /api/billing/pay` — signed in. Books the intent: plan, method, the email as a
reference. Writes one `payments` row with `status = 'pending'` and returns the
instruction text. It does not move money and does not change the plan.

`GET /api/billing/me` — signed in. Current plan, expiry, prices, methods, last ten
payments.

## What the owner touches

Both require `x-admin-key: <ADMIN_KEY>` (`adminOnly()` in `worker/util.js`):

- `GET /api/billing/payments?status=pending` — the queue to check against your own
  Cash App/Chime history.
- `POST /api/billing/paid` with `{ "id": "<payment id>" }` — marks it paid, sets the
  plan, and extends the expiry. Extending an unexpired plan adds to the end of it
  instead of overwriting; a lapsed one starts from now.
- `POST /api/billing/tax` and `POST /api/billing/payout` — contributor side only;
  a payout refuses until tax status is `verified`.

No `ADMIN_KEY` means the owner half is unreachable through the API, and the only way
to activate a plan is a manual `UPDATE` on `users`.

## The tables

`plan_prices` — the switchboard. `price_cents`, `period_months`, `active`.

```sql
-- change a price
UPDATE plan_prices SET price_cents = 2900, updated_at = '2026-11-07T00:00:00.000Z' WHERE plan = 'pro';

-- turn selling off entirely (this is the billing switch)
UPDATE plan_prices SET active = 0 WHERE price_cents > 0;

-- turn it back on
UPDATE plan_prices SET active = 1 WHERE price_cents > 0;
```

`GET /api/billing/methods` filters on `active = 1 AND price_cents > 0`, so deactivating
every paid row returns `"prices": []` and the panel shows a paused message. Nothing
else has to change and no deploy is needed.

`payments` — one row per intent: `id`, `user_id`, `plan`, `amount_cents`, `method`,
`reference`, `note`, `status` (`pending` | `paid`), timestamps. The amount is copied at
booking time, so a later price change does not rewrite what someone was asked to send.

## Secrets

| name | what it is | needed for |
|---|---|---|
| `CASHAPP_TAG` | the `$cashtag`, e.g. `$nspiredcc` | showing where to pay |
| `CHIME_TAG` | Chime sign-in handle | showing the Chime option |
| `ADMIN_KEY` | any long random string | confirming payments, reading the queue |

Set them with `wrangler secret put NAME` (stdin, never in a file or a shell history
you keep). If neither handle is set, `/api/billing/methods` answers `503
payment_not_configured` rather than showing a dead panel.

## The QR code

Cash App takes an amount in the URL:

```
https://cash.app/$nspiredcc/19.00
```

The panel builds that string from the handle and the selected price, then draws the
modules as a single SVG path with `qrcode-generator` — in the browser, at render time.
Nothing about the buyer leaves the site, and there is no image request, no third-party
QR service and no canvas.

Two details that matter:

- **Quiet zone.** A QR needs 4 clear modules on every side. They are part of the SVG
  (`viewBox="-4 -4 …"`), not the padding around it, so restyling the panel cannot make
  the code unscannable.
- **Verify by decoding.** Encoding is easy to get subtly wrong, so the check is a real
  decode: rasterise the matrix and read it back with `jsQR`, asserting the string
  matches the link exactly. Do the same in the new project.

Chime has no pay-by-link, so it is a handle, an amount and "put your email in the note".

## Porting it to the exhibits builder

1. Copy `worker/billing.js`, and `adminOnly` / `fail` / `json` / `nowIso` /
   `readBody` / `sessionToken` from `worker/util.js`. Point the session lookup at that
   app's auth (`findUserBySession` is the only auth dependency).
2. Run the payments migration: `plan_prices`, `payments`, and
   `ALTER TABLE users ADD COLUMN plan_expires_at TEXT`. Keep the seeded rows out, or set
   the price deliberately — a placeholder price that nobody approved will go live.
3. Mount it at `/api/billing` before the static-asset fallback, the same way
   `worker/index.js` does.
4. Copy `src/components/home/PayPanel.jsx` and `npm i qrcode-generator`. It needs only
   `/api/billing/methods` to work; it has no dependency on the rest of this app.
5. Set the two handles and the admin key as secrets. Verify `/api/billing/methods`
   returns the handle you expect before announcing anything.

What it deliberately does not do: no card capture, no automatic reconciliation, no
refunds, no subscription renewal — a plan simply lapses at `plan_expires_at` and the
account drops back to the free tier. Adding a processor later means replacing step 3,
not the data model.
