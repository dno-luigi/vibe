// AI generation for the builder (src/lib/generate.js -> ai.chat), behind the
// gateway in gateway.js.
//
// Which models a visitor may use comes from their tier, and every attempt is
// written to ai_events with its tokens, cost and latency, so nothing is
// unmetered:
//
//   free     the free OpenRouter models only, 3 a day per household
//   starter  Nemo first (fast, ~$0.00002 a page), free models behind it
//   pro      Nemo and ling, then the free models
//
// A free page is counted against the address, its /24 block and the device id,
// and refused outright on a hosting or VPN network. Every generation also
// records the design signature of the page it produced, so signing up again with
// a new email does not buy a fresh allowance (see abuse.js).
import { accountPages, freeUsage, paletteSignature, promptSignature, recordFreeUse, recordSignals, signalsFor, styleSignature } from "./abuse.js";
import { costOf, planFor, recordEvent, resolveIdentity } from "./gateway.js";
import { hasProxy, proxyChat } from "./orproxy.js";
import { captureTemplate, parsePage, shouldCapture } from "./templates.js";
import { fail, json, nowIso } from "./util.js";

// Measured: at max_tokens 4096 this is the only Workers AI model tested that
// returns HTML markup; llama-3.3 and llama-4-scout emit html fields with no tags.
const DEFAULT_WORKERS_AI_MODEL = "@cf/zai-org/glm-4.7-flash";
const DEFAULT_OPENAI_MODEL = "gpt-4o-mini";
const OPENROUTER_BASE = "https://openrouter.ai/api/v1";
const OPENAI_BASE = "https://api.openai.com/v1";

function useWorkersAi(env) {
  return String(env.AI_FALLBACK || "").trim().toLowerCase() === "workers-ai";
}

function configured(env) {
  // The ORPROXY binding is enough on its own: it is the account's inference door
  // and it holds the key, so a proxy-only deployment needs no secret here.
  return !!(hasProxy(env) || env.OPENROUTER_API_KEY || env.OPENAI_API_KEY || (env.AI && useWorkersAi(env)));
}

function clean(messages, system) {
  const list = [];
  if (system) list.push({ role: "system", content: String(system).slice(0, 20_000) });
  for (const message of Array.isArray(messages) ? messages : []) {
    const role = message && ["system", "user", "assistant"].includes(message.role) ? message.role : "user";
    const content = String((message && message.content) || "").slice(0, 60_000);
    if (content) list.push({ role, content });
  }
  // The newest turns are what matter; the full history is not sent again.
  return list.slice(-20);
}

export async function handleAi(request, env, body) {
  if (body.op === "image") return fail(501, "not_supported", "Image generation is not set up on this site.");

  if (!configured(env)) {
    return fail(
      503,
      "ai_not_configured",
      "AI generation is not connected. Deploy the ORPROXY proxy this account binds, or add an OPENROUTER_API_KEY secret (see README.md); Workers AI can serve as an opt-in fallback with AI_FALLBACK=workers-ai.",
    );
  }

  const messages = clean(body.messages, body.system);
  if (!messages.length) return fail(400, "empty_prompt", "Describe the page you want first.");

  const db = env.DB;
  const day = nowIso().slice(0, 10);
  const identity = db ? await resolveIdentity(request, db) : { tier: "free", userId: null };
  const plan = planFor(env, identity.tier);
  const signals = await signalsFor(request);
  const lastPrompt = messages.length ? messages[messages.length - 1].content : "";
  const promptSig = await promptSignature(lastPrompt);

  if (db) {
    if (identity.tier === "free") {
      // Free pages are for households. A rented host or a VPN is how a free
      // allowance gets farmed, so those connections are asked to sign in.
      if (signals.proxy && String(env.FREE_ALLOW_PROXY || "").toLowerCase() !== "on") {
        return fail(
          403,
          "vpn_detected",
          "Free pages are not served over a VPN or a hosting network. Turn it off, or create an account to keep generating.",
        );
      }
      const used = await freeUsage(env, db, day, signals);
      if (used >= plan.limit) {
        return fail(
          429,
          "rate_limited",
          `That is all ${plan.limit} free pages for today. Create an account for a monthly allowance and saved pages.`,
        );
      }
    } else {
      // The allowance follows the person, not the login: accounts that generate
      // the same pages share one count.
      const usage = await accountPages(db, identity.userId, { promptSig });
      if (usage.pages >= plan.limit) {
        return fail(
          429,
          "quota_exceeded",
          `Your plan includes ${plan.limit} pages a month and they are used up.${usage.linked ? " This allowance is shared with the other accounts generating the same pages." : ""}`,
        );
      }
    }
  }

  let result;
  try {
    result = await ask(env, messages, plan, {
      tier: identity.tier,
      userId: identity.userId,
      ipHash: signals.ipHash,
    });
  } catch (err) {
    console.error("ai failed:", err && err.stack ? err.stack : err);
    return fail(502, "ai_failed", "The page could not be generated right now. Try again.");
  }

  const page = result.page || null;
  const exactStyle = page ? await styleSignature(page.css) : "";
  const exactPalette = page ? await paletteSignature(page.css) : "";

  // Contribute the page back as a template: free and starter accounts by default,
  // pro accounts only when they opted in, and never for anonymous visitors
  // unless TEMPLATES_ANONYMOUS is on. Only the skeleton is stored, never the text.
  let templateId = null;
  if (db && page) {
    try {
      const gate = await shouldCapture(env, db, identity);
      if (gate.ok) {
        const captured = await captureTemplate(env, {
          page,
          prompt: lastPrompt,
          vibe: body.vibe || "",
          contributorId: gate.contributorId,
          creditMode: gate.creditMode,
          styleSig: exactStyle,
          paletteSig: exactPalette,
          promptSig,
        });
        templateId = captured ? captured.id : null;
      }
    } catch (err) {
      console.error("templates: capture hook failed:", err && err.message ? err.message : err);
    }
  }

  if (db) {
    if (identity.tier === "free") await recordFreeUse(env, db, day, signals);
    await recordSignals(env, {
      ...signals,
      userId: identity.userId,
      tier: identity.tier,
      promptSig,
      styleSig: exactStyle,
      paletteSig: exactPalette,
      templateId,
    });
  }

  const used = db && identity.userId ? (await accountPages(db, identity.userId, { promptSig })).pages : null;
  return json({
    text: result.text,
    tier: identity.tier,
    model: result.model,
    plan: { period: plan.period, limit: plan.limit, used },
  });
}

/** How long one model gets before the next is tried. Free models often stall. */
function timeoutFor(env) {
  return Math.max(5_000, Number(env.AI_TIMEOUT_MS || 60_000) || 60_000);
}

const JSON_SCHEMA = '{"title": string, "markdown": string, "html": string, "css": string}';

/** Providers that honour response_format: json_object. Asking others can 400. */
const JSON_MODE = [/^mistralai\//, /^openai\//, /^google\//, /^meta-llama\//, /^inclusionai\//, /^qwen\//, /^deepseek\//, /^anthropic\//];

function wantsJson(model) {
  return JSON_MODE.some((pattern) => pattern.test(String(model || "")));
}

/**
 * The schema the model must copy, as the last thing it reads. A long brief alone
 * is not enough: the small fast models drift into prose or invent their own keys,
 * and the most recent instruction is the one they actually follow.
 */
function withSchema(messages) {
  return [
    ...messages,
    {
      role: "user",
      content: `Reply with one JSON object and nothing else: ${JSON_SCHEMA}. "markdown" or "html" must hold the page itself, not a description of it. No prose, no code fences.`,
    },
  ];
}

/** The model's own unusable answer, handed back with the schema once more. */
function repairMessages(messages, bad) {
  return [
    ...messages,
    { role: "assistant", content: String(bad || "").slice(0, 12_000) },
    {
      role: "user",
      content: `That reply is not usable. Answer again with ONLY ${JSON_SCHEMA} — no prose, no code fences, no nested "page" object. "markdown" or "html" must contain the actual page markup; one of them must not be empty.`,
    },
  ].slice(-20);
}

function mergeUsage(a, b) {
  if (!a && !b) return null;
  const pick = (key) => (Number(a && a[key]) || 0) + (Number(b && b[key]) || 0);
  return { prompt_tokens: pick("prompt_tokens"), completion_tokens: pick("completion_tokens"), total_tokens: pick("total_tokens") };
}

/**
 * A reply that is not a page is a failed attempt, not a page. Models that ignore
 * the schema (an object of headings, a truncated stream) used to be recorded as
 * successes and handed to the builder, which then had nothing to show.
 */
function pageOf(text) {
  if (!String(text || "").trim()) throw new Error("The model returned nothing.");
  const page = parsePage(text);
  if (!page) throw new Error("The model's reply was not a JSON page.");
  if (!(page.markdown.trim() || page.html.trim())) throw new Error("The model's page had no markdown or html.");
  return page;
}

/**
 * Try the tier's models in order, then the optional fallbacks. Every attempt is
 * recorded, successful or not, so the metrics show refusals and dead models too.
 */
async function ask(env, messages, plan, ctx) {
  let lastError;
  const brief = withSchema(messages);

  for (const model of plan.models) {
    if (!env.OPENROUTER_API_KEY && !hasProxy(env)) break;
    const started = Date.now();
    // One deadline for the whole model, repair pass included, so a retry cannot
    // push the visitor's wait past what the tier is allowed.
    const deadline = started + timeoutFor(env);
    const call = (extra) => askModel({ env, base: OPENROUTER_BASE, key: env.OPENROUTER_API_KEY, model, deadline, ...extra });
    try {
      const first = await call({ messages: brief });
      let text = first.text;
      let usage = first.usage;
      let page;
      try {
        page = pageOf(text);
      } catch {
        // The usual miss: the fast cheap model answered in a shape the builder
        // cannot use. One repair with its own answer in hand is far cheaper than
        // falling through to a slow model for 50 seconds.
        const repair = await call({ messages: repairMessages(brief, text), temperature: 0.2 });
        text = repair.text;
        usage = mergeUsage(first.usage, repair.usage);
        page = pageOf(text);
      }
      await recordEvent(env, {
        ...ctx,
        provider: "openrouter",
        model,
        ms: Date.now() - started,
        usage,
        cost: costOf(model, usage),
        ok: true,
      });
      return { text, model, page };
    } catch (err) {
      lastError = err;
      await recordEvent(env, {
        ...ctx,
        provider: "openrouter",
        model,
        ms: Date.now() - started,
        ok: false,
        error: err && err.message,
      });
      console.error(`ai: ${model} failed, trying the next model:`, err && err.message ? err.message : err);
    }
  }

  // The fallbacks below are paid or shared account resources, so the free tier
  // never reaches them: a visitor without an account only ever gets free models.
  if (plan.tier !== "free" && env.OPENAI_API_KEY) {
    const model = env.AI_MODEL || DEFAULT_OPENAI_MODEL;
    const started = Date.now();
    try {
      const out = await openAiCompatible({
        base: env.OPENAI_BASE_URL || OPENAI_BASE,
        key: env.OPENAI_API_KEY,
        model,
        messages: brief,
        timeoutMs: timeoutFor(env),
      });
      const page = pageOf(out.text);
      await recordEvent(env, {
        ...ctx,
        provider: "openai",
        model,
        ms: Date.now() - started,
        usage: out.usage,
        cost: costOf(model, out.usage),
        ok: true,
      });
      return { text: out.text, model, page };
    } catch (err) {
      lastError = err;
      await recordEvent(env, { ...ctx, provider: "openai", model, ms: Date.now() - started, ok: false, error: err && err.message });
      console.error("ai: openai failed:", err && err.message ? err.message : err);
    }
  }

  if (plan.tier !== "free" && env.AI && useWorkersAi(env)) {
    const started = Date.now();
    const model = env.AI_MODEL || DEFAULT_WORKERS_AI_MODEL;
    try {
      const out = await workersAi(env, brief, model);
      const page = pageOf(out.text);
      await recordEvent(env, {
        ...ctx,
        provider: "workers-ai",
        model,
        ms: Date.now() - started,
        usage: out.usage,
        ok: true,
      });
      return { text: out.text, model, page };
    } catch (err) {
      lastError = err;
      await recordEvent(env, { ...ctx, provider: "workers-ai", model, ms: Date.now() - started, ok: false, error: err && err.message });
      console.error("ai: workers-ai failed:", err && err.message ? err.message : err);
    }
  }

  throw lastError || new Error("No AI provider answered.");
}

async function workersAi(env, messages, model) {
  // Workers AI defaults to 256 output tokens, which cuts a page's JSON in half.
  const out = await env.AI.run(model, { messages, max_tokens: Number(env.AI_MAX_TOKENS || 4096) || 4096 });
  // Newer Workers AI models answer in the OpenAI shape (result.choices[0])
  // instead of result.response, so both are read here.
  const text =
    typeof out === "string"
      ? out
      : out &&
        (out.response ??
          (out.choices && out.choices[0] && out.choices[0].message && out.choices[0].message.content));
  if (!text) throw new Error("The model returned nothing.");
  return { text: String(text), usage: (out && out.usage) || null };
}

/** One model call with the shape this builder needs: JSON mode, a token ceiling. */
function askModel({ env, base, key, model, messages, deadline, temperature }) {
  const timeoutMs = Math.max(5_000, deadline - Date.now());
  // Without a ceiling the provider picks one, and a page cut in half is not JSON.
  const maxTokens = Number(env.AI_MAX_TOKENS || 4096) || 4096;
  // The account's inference door first; the direct provider call is the fallback.
  if (hasProxy(env)) return proxyChat(env, { model, messages, maxTokens, temperature: temperature ?? 0.8, timeoutMs });
  return openAiCompatible({
    base,
    key,
    model,
    messages,
    temperature,
    timeoutMs,
    jsonMode: wantsJson(model),
    maxTokens,
  });
}

async function openAiCompatible({ base, key, model, messages, timeoutMs, temperature, jsonMode, maxTokens }) {
  const deadline = Date.now() + (timeoutMs || 60_000);
  // Ask for JSON where the provider supports it, then once more without it if the
  // provider rejects the parameter rather than the prompt.
  const attempts = jsonMode ? [true, false] : [false];
  let lastError;

  for (const useJson of attempts) {
    // Without a deadline a stalled free model holds the request for minutes and
    // the visitor only sees the error at the end. Aborting moves to the next model.
    const remaining = Math.max(5_000, deadline - Date.now());
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    const payload = { model, messages, temperature: temperature ?? 0.8 };
    if (Number(maxTokens) > 0) payload.max_tokens = Number(maxTokens);
    if (useJson) payload.response_format = { type: "json_object" };

    let res;
    try {
      res = await fetch(`${String(base).replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      if (err && err.name === "AbortError") {
        throw new Error(`${model} did not answer within ${Math.round(remaining / 1000)}s.`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = (data && data.error && data.error.message) || `The AI provider answered ${res.status}.`;
      if (useJson && (res.status === 400 || res.status === 422)) {
        lastError = new Error(message);
        continue;
      }
      throw new Error(message);
    }
    const text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (!text) {
      lastError = new Error("The model returned nothing.");
      continue;
    }
    return { text: String(text), usage: (data && data.usage) || null };
  }

  throw lastError || new Error("The model returned nothing.");
}
