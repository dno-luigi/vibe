# Vibe Microsite Builder

Describe a page in plain words and get Markdown, HTML and CSS back. Edit every
line, push the styling, then export or publish a tiny site.

    npm install
    npm run dev      # http://localhost:5173  (the app)
    npm run api      # http://127.0.0.1:8787  (the backend, in another terminal)
    npm run build    # static files in dist/
    npm run deploy   # build, then deploy the Worker and the app to Cloudflare

Every page is in `src/pages`, shared parts in `src/components`, and the design tokens
(colors, fonts, radius) in `site.json` and `tailwind.config.js`.

## Backend: Cloudflare, not Wron

The site was exported from Wron, whose hosted backend served accounts, the
`sites` table, contact forms and AI generation. That connection is replaced by a
Cloudflare Worker in this repo, so the data lives in your own account:

| What | Where |
| --- | --- |
| API (`/api/site/:id/auth`, `/db`, `/forms`, `/ai`) | `worker/index.js` |
| Accounts and sessions | `worker/auth.js`, tables `users` and `sessions` |
| The `sites` table (from `db/schema.json`) | `worker/db.js`, table `sites` |
| Contact form entries | table `form_submissions` |
| AI usage counting | `worker/ai.js`, table `ai_usage` |
| Schema and indexes | `migrations/0001_init.sql` |
| Worker, assets and D1 binding | `wrangler.jsonc` |

The client kit in `src/wron-kit` keeps its API (`useUser`, `auth`, `table`,
`useForm`, `ai`) and now talks to this Worker: `index.html` sets
`window.__SITE__` to the site's own origin, and the kit calls
`/api/site/<siteId>/<action>` there.

Access rules for `sites` are enforced in the Worker, not the browser: anyone can
read a site (a published page is public), signed-in people can publish, and only
the author can update or delete their row.

### First deploy

1. `npx wrangler login` (or set `CLOUDFLARE_API_TOKEN` in CI).
2. Create the database and copy its id into `wrangler.jsonc`:

       npx wrangler d1 create vibe-microsite-builder

   Replace `REPLACE_WITH_YOUR_D1_DATABASE_ID` with the `database_id` it prints.
3. Create the tables (remote, and `--local` for your dev database):

       npm run db:migrate
       npm run db:migrate:local

4. `npm run deploy`.

The Worker serves `dist/` and every non-API path falls back to `index.html`, so
`/builder` and `/s/<slug>` load the app.

### AI generation

Generation runs on OpenRouter only; Workers AI is kept for other work:

1. OpenRouter: `npx wrangler secret put OPENROUTER_API_KEY`. Generation tries
   `mistralai/mistral-nemo` (about $0.00002 a page), then the free
   `stealth/crouton-alpha` and `openrouter/free`, so a fallback page costs
   nothing. `OPENROUTER_MODEL` replaces that list with a comma-separated one.
   Measured cost, latency and output quality for every model tried, for reuse in
   other projects: [docs/model-benchmarks.md](docs/model-benchmarks.md).
2. Workers AI is **not** in the generation chain. The `"ai"` binding in
   `wrangler.jsonc` stays available for other work; to let it serve pages as a
   last resort, add `AI_FALLBACK` = `workers-ai` to `vars`. It then runs
   `@cf/zai-org/glm-4.7-flash` (the only Workers AI model tested that returns
   HTML markup) with `AI_MAX_TOKENS` (default 4096 — its own default of 256
   tokens truncates a page).

`worker/ai.js` moves on only when a provider fails; `npx wrangler tail` shows
which provider answered. For local `npm run api`, put the key in `.dev.vars`
(gitignored). A plain OpenAI-compatible key also works (`OPENAI_API_KEY`, plus
`OPENAI_BASE_URL` / `AI_MODEL`) and is tried between the two.

### The gateway: tiers, allowances and metrics

Who is asking decides which models they get, and every model attempt is measured
(see [worker/gateway.js](worker/gateway.js)):

| tier | who | models, in order | allowance |
|---|---|---|---|
| `free` | anyone not signed in | `stealth/crouton-alpha`, `openrouter/free` | `AI_DAILY_LIMIT` (3) pages a day, counted by address, /24 and device |
| `starter` | a signed-in account | `mistralai/mistral-nemo`, then the free models | `STARTER_MONTHLY_PAGES` (300) a month |
| `pro` | an account on the pro plan | nemo, `inclusionai/ling-3.0-tiny`, then the free models | `PRO_MONTHLY_PAGES` (3000) a month |

The tier comes from the session in D1, never from the browser, and a free
visitor can never be pointed at a paid model. Each attempt is written to
`ai_events` with its tier, provider, model, tokens, cost and latency, so a
refusal is visible next to a success.

- `GET /api/gateway/me` — the caller's tier, model list and usage.
- `GET /api/gateway/metrics?days=7` — calls, pages, spend, per tier, per model
  and per day.
- `POST /api/gateway/plan` `{ "email": "…", "plan": "pro" }` — move an
  account between `free`, `starter` and `pro`.

The last two need an `ADMIN_KEY` secret and an `x-admin-key` header. Run
`npm run db:migrate` to add the `plan` column and the `ai_events` table.

### The template library and contributor credits

Successful generations feed a template library (`worker/templates.js`). A stored
template is **not** the page someone wrote: text becomes slots (`{{headline}}`,
`{{bullet}}`), links, images and CSS comments are removed, and the row is only
linked to an account when that contributor opted in. A page is only stored when
it scores at least 0.6 (a width breakpoint, no fixed wide elements, variables,
enough slots, a reduced-motion path), and `structure_hash` dedupes repeats.

| who | captured? | credited? |
|---|---|---|
| anonymous visitor | only with `TEMPLATES_ANONYMOUS=on` | no |
| signed-in (starter) | yes, by default | no |
| paid (`pro`) | no — paid pages stay private | — |
| opted-in contributor | yes, any tier | yes, display name on the card |

- `GET /api/gateway/templates?archetype=&limit=` — signed-in only.
- `POST /api/gateway/templates/use` `{ "id": "…" }` — returns `{ template, markdown }`
  with the slots filled from starter copy.
- `GET|POST /api/gateway/contributor` — balance, tax status and templates;
  `enroll` with a display name; `redeem` with `"credit"` (instant) or `"cash"`.
- `POST /api/gateway/contributor/accrue` `{ "month": "2026-11", "pool_cents": 90000 }`
  — admin only; splits a royalty pool by paid uses and writes the ledger.

Cash payouts are refused with `tax_info_required` until a contributor's
`tax_status` is `verified` (W-9 / W-8BEN and a payout account), because credits
are not money. `TEMPLATES_ANONYMOUS=on` includes anonymous free generations.

With none, the builder still works by hand: only the prompt button reports
that generation is not connected. `AI_DAILY_LIMIT` (default 3 per household per day, counted by address, /24 and device)
keeps an open builder from spending without limit.

### Notes

- Contact form entries are stored in D1, not emailed. Read them with
  `npx wrangler d1 execute vibe-microsite-builder --remote --command "SELECT form, data, created_at FROM form_submissions ORDER BY created_at DESC"`,
  or add email delivery with a provider of your choice.
- Passwords are hashed with PBKDF2-SHA256 (100,000 iterations) in WebCrypto.
  Sign-in signs up on the Workers Paid plan with a larger CPU budget if the free
  plan's 10 ms per request is too tight.
- Google sign-in, owner passes, Stripe checkout, file uploads and appointments
  were Wron features and are not implemented here; those endpoints answer with a
  readable "not set up" error.

## Getting paid without a processor

No Stripe, no card network, no balance to keep. One table and one decision.

- `POST /api/billing/pay` (signed in) books a plan and says how it was sent. The reply names the amount, the Cash
  App/Chime handle and where to send it.
- The owner checks their Cash App/Chime history and calls `POST /api/billing/paid` with `x-admin-key` and the payment
  id. That marks it paid and sets the plan with an expiry, in one step.
- `GET /api/billing/payments?status=pending` is the queue; `GET /api/billing/me` is what the buyer sees.
- Prices are rows in `plan_prices` (`starter` 0, `pro` 1900 cents for a month), changeable without a deploy.
- Contributor money leaves the same way: `POST /api/billing/tax` records a verified W-9/W-8BEN, then
  `POST /api/billing/payout` records the transfer and debits their credit balance.

Secrets: `CASHAPP_TAG`, `CHIME_TAG`. A plan lapses on its `plan_expires_at` and the account drops back to the
signed-in allowance.

## Three free pages, and why a VPN does not help

`AI_DAILY_LIMIT` is 3. The counts live in the `VIBE` KV namespace — `free:<day>:ip|net|dev:<hash>`, 48 hour TTL — so a
generation costs a KV read rather than a D1 round trip, with `ai_usage` keeping the audit row. The largest of the three
counts wins, so a new address keeps the device count and a new device keeps the address count. Requests from a hosting
or VPN network get `403 vpn_detected`; `FREE_ALLOW_PROXY=on` allows them.

Signing in does not reset it. Every generation records the page's design signature in `generation_signals`, and an
account generating what another account already generated shares its monthly allowance. `GET /api/gateway/abuse`
(admin) lists shared designs, hosting networks and repeated briefs. The signature is internal and never returned.

## Templates repeat on purpose

A template is a design without its copy: slots instead of text, positional class names (`c1`, `c2`), links, inline
styles and ids removed, colours replaced by `--tone-N` placeholders. Bodies live in R2 at `templates/<id>.json`; D1
holds the metadata, the hash and the counts.

Everyone who picks a template gets **the same layout and the same class names**, with their own palette dropped into
the tone placeholders — that repetition is what makes a returning account recognisable. The contributed page's exact
signature (`style_sig`, `palette_sig`, `prompt_sig`) is kept privately for the fraud check and never appears in a
response.
