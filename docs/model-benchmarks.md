# Model benchmarks

Measured 2026-11-07 against OpenRouter's `/api/v1/chat/completions`, using this
project's real generation prompt (`SYSTEM` in `src/lib/generate.js`) and one
fixed brief: a dark-neon one-screen landing page for a coffee subscription
called "Bean Club" (headline, three bullets, signup button).

Method: `temperature: 0.8`, no `max_tokens`, one call per model, response parsed
exactly as the builder parses it (substring from the first `{` to the last `}`
must be valid JSON). Latency is wall time from request to response; cost is the
`usage.cost` OpenRouter reports for that call, which is the running cost **per
generated page** at this prompt size.

Every model here was also reachable through the Worker's own provider chain
(Workers AI → OpenRouter models) unless noted.

## Results

| Model | $/M in | $/M out | Latency | Tokens in/out | Cost/page | JSON | Page shape (md / html / css chars) |
|---|---|---|---|---|---|---|---|
| `openai/gpt-oss-20b` | 0.030 | 0.130 | **4.2 s** | 456 / 675 | **$0.000014** | valid | 137 / 0 / 1324 |
| `mistralai/mistral-nemo` | 0.029 | 0.030 | 10.0 s | 398 / 611 | **$0.000020** | valid | 215 / 111 / 1198 |
| `inclusionai/ling-3.0-tiny` | 0.015 | 0.045 | 11.6 s | 419 / 1901 | $0.000092 | valid | 252 / **1922** / 2273 |
| `prism-ml/ternary-bonsai-2-9b` | 0.080 | 0.130 | 44.5 s | 409 / 2402 | $0.000345 | **truncated** | cut off mid-`html` |
| `~z-ai/glm-flash-latest` | 0.029 | 0.092 | 53.0 s | 396 / 4133 | $0.000393 | valid | 464 / 110 / 4008 |
| `nex-agi/nex-n2.5-mini` | 0.025 | 0.100 | 19.5 s | 408 / 4657 | $0.000476 | valid | 239 / 232 / 4199 |
| `qwen/qwen3.6-35b-a3b` | 0.100 | 0.900 | 37.2 s | 409 / 6800 | $0.000630 | valid | 159 / 124 / 4437 |
| `qwen/qwen3.7-flash` | 0.030 | 0.130 | 51.3 s | 409 / 4932 | $0.000653 | valid | 233 / 172 / 4313 |
| `nvidia/nemotron-3.5-lightning` | 0.070 | 0.200 | 65.0 s | 411 / 9542 | $0.001155 | valid | 146 / **0** / 1497 |
| `stealth/crouton-alpha` | 0 | 0 | 50.0 s | 396 / 1152 | **$0** | valid | 321 / 148 / 3429 |
| `liquid/lfm-3-1.7b:free` | 0 | 0 | 29.3 s | 410 / 8192 | $0 | **not JSON** | prose, hit the 8k cap |
| `openrouter/free` | 0 | 0 | 13.5 s | — | $0 | valid | routed to a free Nemotron endpoint |
| `google/gemma-4-31b-it:free` | 0 | 0 | — | — | — | **429** | rate limited on the free tier |
| Workers AI `llama-3.3-70b-instruct-fp8-fast`, default cap | 0.293 | 2.253 | 4.0 s | 418 / 256 | $0.000699* | **truncated** | invalid JSON, cut at 256 tokens |
| Workers AI `llama-3.3-70b-instruct-fp8-fast`, `max_tokens: 2048` | 0.293 | 2.253 | 9.4 s | 418 / 366 | $0.000947* | valid | 182 / **0** / 984 |
| Workers AI `llama-3.3-70b-instruct-fp8-fast`, `max_tokens: 4096` | 0.293 | 2.253 | 6.8 s | 418 / 378 | ~$0.0010 | valid, thin | 193 / 53 / 877, no html tags |
| Workers AI `llama-4-scout-17b-16e-instruct` | — | — | 10.1 s | 396 / 404 | ~$0.0005 | valid, thin | 216 / 43 / 928, no html tags |
| Workers AI `glm-4.7-flash` | — | — | 41.3 s | 389 / 2524 | ~$0.0010 | valid, **real html** | 128 / 315 / 2668, 25 vars |
| Workers AI `qwen3.8-27b` | — | — | 100.2 s | 447 / 4096 | — | not JSON | hit the output cap |
| Workers AI `gpt-oss-20b` | — | — | >120 s | — | — | timed out | no response |

\* Workers AI bills in neurons ($0.011 per 1,000 beyond a free 10,000/day):
26,668 neurons per M input tokens and 204,805 per M output tokens for this
model. The dollar column is the equivalent unit price.

Earlier spot checks on the same prompt: `openai/gpt-4o-mini` $0.00026 at 7.4 s
(valid), `scaledown/summarize` $0.000025 at 3.0 s (too terse for page markup),
`scaledown/extract` rejected the call (requires a `json_schema`).

## Workers AI as the default?

The builder tries Workers AI first (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`),
then OpenRouter. On a real page prompt that first tier is not viable as written:

- **It truncates.** The worker calls `env.AI.run(model, { messages })` with no
  `max_tokens`, and Workers AI defaults to **256** output tokens. The result was
  a JSON object cut off mid-`html` (799 chars), which the builder's parser
  rejects — so a real page request currently fails at the first tier and only
  succeeds if a fallback model answers.
- **It is the most expensive complete answer here.** With `max_tokens: 2048` it
  returns valid JSON but only 366 tokens of content (md 182, **html 0**, css
  984) at $0.000947 — about 47x `mistralai/mistral-nemo` for a thinner page,
  because output is $2.253/M tokens.
- **The free allowance is small.** 10,000 neurons/day covers roughly a few dozen
  pages at this size, after which it is billed per neuron.

So yes: the OpenRouter models supplant it on quality and cost. Generation now
runs on OpenRouter only, tiered by the gateway: free visitors get the two free
models, signed-in accounts get Nemo first (then the free ones), and `pro`
accounts also get ling. Workers AI is out of the chain and joins it only when
`AI_FALLBACK=workers-ai` is set, which leaves the account's neurons and ~100
free pages/day for other work.

### What it took to make Workers AI produce a real page

Three changes, all in `worker/ai.js`:

1. **An explicit `max_tokens`.** Unset, Workers AI stops at 256 tokens and the
   JSON never closes. The worker now passes `AI_MAX_TOKENS` (default 4096).
2. **Reading both response shapes.** Newer Workers AI models (`glm-4.7-flash`,
   `qwen3.8-27b`, `deepseek-v4-*`) answer in the OpenAI shape,
   `result.choices[0].message.content`, instead of `result.response`. The old
   code read only `.response`, so those models looked like they "returned
   nothing" and the provider was skipped entirely.
3. **The right model.** At `max_tokens: 4096`, `@cf/zai-org/glm-4.7-flash` is the
   only candidate that emitted HTML markup (`<main>`/`<section>`, 315 chars,
   2668 chars of CSS with 25 `var()` references). `llama-3.3-70b` and
   `llama-4-scout` return 43-53 char html fields with no tags, `qwen3.8-27b`
   spent 100 s and still hit the cap, and `gpt-oss-20b` timed out past 120 s.
   The worker's default Workers AI model is therefore `glm-4.7-flash`.

Cost is about 90 neurons (~$0.001) and 41 s per page — acceptable for a last
resort that fits the 10,000 free neurons/day (roughly 100 pages).

## What the numbers mean

- **Cheapest usable page: `mistralai/mistral-nemo`** at $0.000020 and 10 s. It
  completes the object, writes both markdown and html, and includes a
  reduced-motion block.
- **Cheapest call overall: `openai/gpt-oss-20b`** at $0.000014 and 4.2 s, but it
  returns an empty `html` field, so a page built from it has no body markup
  beyond the generated markdown. Fine for text-only work, not for this builder.
- **Richest page: `inclusionai/ling-3.0-tiny`** at $0.000092 and 11.6 s — the
  only model that returned a substantial html block (1922 chars) alongside
  2273 chars of CSS, and still 12x cheaper than Nemotron for a far better page.
- **Free tier is unreliable as a primary:** both free models either
  rate-limited (429) or burned the whole completion budget without producing
  JSON, and `stealth/*` models may have prompts retained by the provider for
  evaluation.
- **Output volume drives cost, not price per token.** `nvidia/nemotron-3.5-lightning`
  is mid-priced but spent 9542 completion tokens to produce a page with no html,
  making it the most expensive result here and the slowest (one attempt produced
  nothing at all inside 110 s despite all five endpoints reporting 100% uptime).
- **Qwen's small models are strong writers but poor value here** — good CSS
  token discipline (43-45 `var()` references, keyframes, media queries) at 3-5x
  the cost per page of Mistral Nemo.

## Reuse in other applications

For cheap, reliable structured output on prompts of this size:

1. `mistralai/mistral-nemo` — best cost/quality balance, a complete page with
   html at $0.000020 and ~10 s.
2. `inclusionai/ling-3.0-tiny` — second best, and the richest html output of
   any model tested ($0.000092, ~12 s).
3. `openai/gpt-oss-20b` — fastest and cheapest ($0.000014) when the reply does
   not need to contain html.

Avoid as a sole provider: `liquid/lfm-3-*:free` (cannot hold a large JSON
contract), `prism-ml/ternary-bonsai-2-*` (truncates at page size on the 9B tier),
and free-tier models generally (429s).

## Reproducing

The harness reads the prompt straight out of the source, so it stays in sync:

```js
const SYSTEM = /const SYSTEM = `([\s\S]*?)`;/.exec(
  readFileSync("src/lib/generate.js", "utf8")
)[1];
// POST https://openrouter.ai/api/v1/chat/completions
// { model, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: brief }], temperature: 0.8 }
```

Cost per page = `usage.prompt_tokens * price_in / 1e6 + usage.completion_tokens
* price_out / 1e6`. Prices move; re-check them against
`https://openrouter.ai/api/v1/models` before budgeting.
