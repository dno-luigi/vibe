#!/usr/bin/env node
// Put the same screenshot in front of several vision models and compare what you
// actually get: latency, dollars, and whether the reply parses as the JSON the
// visual check needs.
//
//   node scripts/vision-shootout.mjs <image.jpg|png> [model ...]
//
// Models default to the ones this project has considered. Pricing is read from
// OpenRouter's own catalogue at run time, so the costs are today's, not a comment.
import { readFile } from "node:fs/promises";

const DEFAULT_MODELS = [
  "inclusionai/ling-3.0-flash-vl",
  "google/gemma-3-4b-it",
  "qwen/qwen3.7-flash",
  "google/gemma-4-31b-it:free",
  "nvidia/nemotron-3.5-super-vl:free",
];

const PROMPT = [
  "You are reviewing a screenshot of a small web page that was just generated.",
  'Reply with JSON only: {"verdict":"ok"|"issues","issues":[{"where":"header|hero|nav|body|footer","problem":"what is visibly wrong","fix":"the CSS or text change that fixes it"}]}',
  "Use an empty issues array when the page looks right. No prose, no code fences.",
].join("\n");

const key = process.env.OPENROUTER_API_KEY;
if (!key) {
  console.error("OPENROUTER_API_KEY is not set in this shell.");
  process.exit(1);
}

const [file, ...rest] = process.argv.slice(2);
if (!file) {
  console.error("Usage: node scripts/vision-shootout.mjs <image.jpg|png> [model ...]");
  process.exit(1);
}
const models = rest.length ? rest : DEFAULT_MODELS;

const bytes = await readFile(file);
const mime = /\.png$/i.test(file) ? "image/png" : "image/jpeg";
const dataUrl = `data:${mime};base64,${bytes.toString("base64")}`;

let prices = {};
try {
  const cat = await (await fetch("https://openrouter.ai/api/v1/models")).json();
  for (const m of cat.data || []) prices[m.id] = m.pricing || {};
} catch {
  console.warn("(could not read the model catalogue; costs will be blank)");
}

function costOf(model, usage) {
  const p = prices[model];
  if (!p || !usage) return null;
  return (Number(usage.prompt_tokens || 0) * Number(p.prompt || 0)) + (Number(usage.completion_tokens || 0) * Number(p.completion || 0));
}

function parse(reply) {
  const raw = String(reply || "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return { ok: false, why: "no JSON", issues: 0 };
  try {
    const obj = JSON.parse(raw.slice(start, end + 1));
    const issues = Array.isArray(obj.issues) ? obj.issues : [];
    const complete = issues.every((i) => i && i.problem && i.fix);
    return { ok: complete, why: complete ? "" : "issues missing problem/fix", issues: issues.length, verdict: obj.verdict };
  } catch {
    return { ok: false, why: "unparseable JSON", issues: 0 };
  }
}

const rows = [];
for (const model of models) {
  const started = Date.now();
  let row = { model, ms: 0, cost: null, json: "no", issues: 0, note: "" };
  try {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(60_000),
      body: JSON.stringify({
        model,
        max_tokens: 1200,
        temperature: 0.2,
        reasoning: { enabled: false },
        messages: [{ role: "user", content: [{ type: "text", text: PROMPT }, { type: "image_url", image_url: { url: dataUrl } }] }],
      }),
    });
    row.ms = Date.now() - started;
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const meta = (body.error && body.error.metadata) || {};
      row.note = `${res.status} ${String(meta.raw || (body.error && body.error.message) || "").slice(0, 90)}`;
    } else {
      const reply = body.choices?.[0]?.message?.content;
      const parsed = parse(reply);
      row.json = parsed.ok ? "yes" : "no";
      row.issues = parsed.issues;
      row.note = parsed.ok ? `verdict ${parsed.verdict || "?"}` : parsed.why;
      const cost = costOf(model, body.usage);
      row.cost = cost == null ? null : cost;
    }
  } catch (err) {
    row.ms = Date.now() - started;
    row.note = `fetch failed: ${err.message}`;
  }
  rows.push(row);
  console.log(
    [
      row.model.padEnd(40),
      String(row.ms + "ms").padStart(8),
      (row.cost == null ? "-" : "$" + row.cost.toFixed(6)).padStart(11),
      ("json " + row.json).padEnd(9),
      String(row.issues).padStart(2) + " issues",
      row.note,
    ].join(" | "),
  );
}

const winners = rows.filter((r) => r.json === "yes").sort((a, b) => (a.cost ?? 0) - (b.cost ?? 0));
console.log("\nUsable JSON: " + (winners.map((w) => w.model).join(", ") || "none"));
console.log("Cheapest usable: " + (winners[0] ? `${winners[0].model} ($${(winners[0].cost ?? 0).toFixed(6)})` : "-"));
