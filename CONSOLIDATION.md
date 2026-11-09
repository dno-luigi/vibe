# Consolidation plan

One place to hold what is in flight, what is deliberately parked, and how the
repos relate. Written 2026-11-09. Update the state table as things move; do not
let it drift into a second README.

## Why this file exists

Work has spread across three repos plus a separate Worker, and the docs that
should explain them do not exist yet. Rather than write those pages now, this
note records the plan so nothing is lost between sessions.

## The estate

| Repo / service | What it is | State |
| --- | --- | --- |
| `avibe` (this repo) | Vibe microsite builder. Vite + React front end, Cloudflare Worker back end. The `vibe` app. | Working locally, **uncommitted on this branch**, already deployed |
| `mind` | The truth console: flip-card AI chat plus a keyed `/admin`. Front end and back end for working on the estate. | On `main`, pushed 2026-11-08, documented by `HANDOFF.md` |
| `truth` | Separate Worker. Owns truth writes (`/api/truth/*`); `mind` calls it through the `TRUTH` service binding. | Not reviewed from here |
| `ezxhibitz` | Sibling Cloudflare site: no accounts, R2 files, push-to-deploy. | Reference for the conversion playbook |
| `ai-nspired.com` → `nspired.cc` | **The product.** The Truth Engine audit is the main thing being sold. Rebrand in progress. | Rename not started |

## Branch plan

`main` in `avibe` holds the pre-Cloudflare history: the Wron-era app plus the
two migration commits (`Serve the site's backend from Cloudflare instead of
Wron`, `Point the Worker at the production D1 database`).

The working state — everything in the *Uncommitted work* table below — needs to
live on a new branch rather than `main`, and all further management happens
there. `main` stays as the archive of how the site used to work.

Rules for the new branch:

1. It is the source of truth for the deployed Worker and the app.
2. `main` is not merged forward and not force-pushed. If it needs a fix, that
   fix lands on the new branch first.
3. Deploys run from the new branch only, so branch and live site never disagree.

## Uncommitted work (the thing to copy across)

36 paths. They are the entire Cloudflare backend, so the branch is not usable
until they are committed.

- **Backend (new files):** `worker/abuse.js`, `billing.js`, `gateway.js`,
  `shot.js`, `templates.js`, `vision.js`
- **Backend (modified):** `worker/index.js` (router, gateway routes, admin),
  `worker/ai.js` (+413 lines: tiers, usage, fallbacks), `worker/util.js`
  (`adminOnly()`), `wrangler.jsonc` (D1, KV, R2, AI, BROWSER, `run_worker_first`)
- **Schema:** `migrations/0002_gateway.sql` … `0006_payments.sql`
- **Front end:** `src/lib/project.js` (JSON storage fix + layout),
  `src/pages/Builder.jsx` (layout persistence), `Preview.jsx`, `PromptRail.jsx`,
  `src/components/home/*`, `src/pages/Terms.jsx`, `src/lib/{capture,vision}.js`,
  `src/components/builder/BuildingNote.jsx`, `PayPanel.jsx`
- **Assets:** `public/fonts/` (14 woff2 + `fonts.css`), `scripts/vision-shootout.mjs`
- **Docs:** `README.md` (+121), `docs/model-benchmarks.md`,
  `docs/payments-without-a-processor.md`
- **Not for the branch:** `artifacts/*.png` are verification screenshots, not
  product files. Delete or keep untracked.

## Parked on purpose

These were queued and are now **on hold** — do not start them until asked:

- `AGENTS.md` for `avibe` (with the admin section)
- `AGENTS.md` for `mind` (fronting `HANDOFF.md`)
- `docs/admin.md` — operator runbook for the `adminOnly()` surface
- `docs/wron-to-cloudflare.md` — the Wron → Cloudflare conversion playbook
- Rebrand string audit across repos for `nspired.cc`

## When the docs restart, the facts they need

**Admin is API-only in `avibe`.** `grep -i admin src/` finds nothing: there is no
admin screen. The gate is `adminOnly()` in `worker/util.js` — `ADMIN_KEY` plus
`x-admin-key`, unset → `503 metrics_locked`, wrong → `401 not_allowed`. Seven
actions: metrics, abuse, plan (via `worker/gateway.js`), plus the billing ones.
`ADMIN_KEY` is **not set** on the deployed Worker, so every admin route currently
answers `503`.

**`mind` already has a console** (`/admin`, `ADMIN_KEY`, three read routes) and a
hard rule: it must never gain a truth-write route. Writes go to the `truth`
Worker. That is the model to copy if `avibe` ever gets a real admin page.

**Money never touches Stripe.** Cash App / Chime, admin-confirmed payments,
`plan_prices.active = 0` keeps billing switched off. See
`docs/payments-without-a-processor.md`.

**Two stale README claims**, to fix when the docs restart: it advertises
`POST /api/billing/prices` (no such route exists) and says the starter plan gets
300 pages/month (`wrangler.jsonc` says `STARTER_MONTHLY_PAGES` = 100).

**Rebrand landmines** (`ai-nspired.com` → `nspired.cc`):

1. `mind/public/admin.html` hardcodes `const API_BASE = "https://truth.ai-n.workers.dev"`.
2. Neither `mind` nor `avibe` declares custom domains in `wrangler.jsonc`, so
   domains live in the dashboard and git will not show a missed rename.
3. Brand strings: `mind/public/index.html` says `ai-Ncards` in the title and the
   top bar. The API URL there already derives from the origin.

Worker names, KV ids, the `SESSIONS` Durable Object, R2 buckets and the
`TEP → TRUTH_ENGINE_PROMPT` Secrets Store binding all carry no hostname and
survive the rename untouched.

## Deploy notes

`avibe`, from this branch:

```
npm run build          # must be 0 before deploying
export CLOUDFLARE_API_TOKEN="$CLOUDFLARE_API_KEY"
export CLOUDFLARE_ACCOUNT_ID="$CLOUDFLARE_ID"
npx wrangler deploy
```

Schema changes: `npm run db:migrate` (remote) / `npm run db:migrate:local`.

Live: `https://vibe-microsite-builder.ai-n.workers.dev` — last verified deploy
`934e2442-820d-4003-b97f-c858262e262c`.

Secrets are never written into files: `OPENROUTER_API_KEY` and `CASHAPP_TAG` are
set; `ADMIN_KEY` and `CHIME_TAG` are not.

## Open questions

1. Name of the new `vibe` branch to push to (pending confirmation of the remote).
2. Whether `artifacts/*.png` should be committed, deleted, or gitignored.
3. Whether the `truth` Worker's `/api/truth/*` write routes check their own
   `ADMIN_KEY`. `HANDOFF.md` says `mind`'s key does not protect them.
