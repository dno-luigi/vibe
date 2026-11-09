// The gateway: who is asking decides which models they may use, how many pages
// they get, and every model attempt is measured.
//
//   free     anyone not signed in       the free OpenRouter models only, 3 a day
//   starter  a signed-in account        a paid model first, free ones behind it
//   pro      a paying account           a second paid model joins the list
//
// Nothing here trusts the browser: the tier comes from the session row in D1,
// the allowance is a COUNT over measured events, and the model list is built
// here rather than sent by the client.
import { findUserBySession } from "./auth.js";
import { linkReport } from "./abuse.js";
import { adminOnly, fail, json, nowIso, sessionToken } from "./util.js";

export const FREE = "free";
export const STARTER = "starter";
export const PRO = "pro";

// $ per million tokens, as measured in docs/model-benchmarks.md. A model that is
// not listed is still metered, just without a cost figure.
const PRICES = {
  "mistralai/mistral-nemo": { in: 0.029, out: 0.03 },
  "inclusionai/ling-3.0-tiny": { in: 0.015, out: 0.045 },
  "google/gemma-3-4b-it": { in: 0.05, out: 0.1 },
  "google/gemma-3-12b-it": { in: 0.05, out: 0.15 },
  "google/gemma-3-27b-it": { in: 0.08, out: 0.35 },
  "nvidia/nemotron-3.5-super-vl:free": { in: 0, out: 0 },
  "stealth/crouton-alpha": { in: 0, out: 0 },
  "openrouter/free": { in: 0, out: 0 },
  "openai/gpt-4o-mini": { in: 0.15, out: 0.6 },
};

export function costOf(model, usage) {
  const price = PRICES[model];
  if (!price || !usage) return null;
  const prompt = Number(usage.prompt_tokens || 0);
  const completion = Number(usage.completion_tokens || 0);
  return (prompt * price.in + completion * price.out) / 1e6;
}

function list(env, name) {
  return String(env[name] || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

/** The models, period and allowance for one tier. */
export function planFor(env, tier) {
  if (tier === PRO) {
    return {
      tier: PRO,
      period: "month",
      limit: Math.max(1, Number(env.PRO_MONTHLY_PAGES || 3000) || 3000),
      models:
        list(env, "PRO_MODELS").length > 0
          ? list(env, "PRO_MODELS")
          : ["mistralai/mistral-nemo", "inclusionai/ling-3.0-tiny", "stealth/crouton-alpha", "openrouter/free"],
    };
  }
  if (tier === STARTER) {
    return {
      tier: STARTER,
      period: "month",
      limit: Math.max(1, Number(env.STARTER_MONTHLY_PAGES || 100) || 100),
      models:
        list(env, "OPENROUTER_MODEL").length > 0
          ? list(env, "OPENROUTER_MODEL")
          : ["mistralai/mistral-nemo", "stealth/crouton-alpha", "openrouter/free"],
    };
  }
  // Free is free: no env override here, so an anonymous visitor can never be
  // pointed at a paid model by configuration. Three pages a day is enough to
  // try the thing and not enough to run on.
  return {
    tier: FREE,
    period: "day",
    limit: Math.max(1, Number(env.AI_DAILY_LIMIT || 3) || 3),
    models: ["stealth/crouton-alpha", "openrouter/free"],
  };
}

/** Who is asking, from the session the client kit sends. */
export async function resolveIdentity(request, db) {
  const user = await findUserBySession(db, sessionToken(request));
  if (!user) return { tier: FREE, userId: null, email: null };
  const plan = String(user.plan || STARTER).trim().toLowerCase();
  let tier = plan === PRO ? PRO : plan === FREE ? FREE : STARTER;
  // A paid plan runs until its expiry. Once it lapses the account keeps its
  // pages and history but drops back to the signed-in allowance, so a plan
  // cannot be bought once and kept forever.
  const until = user.plan_expires_at ? String(user.plan_expires_at) : "";
  if (tier === PRO && until && until <= nowIso()) tier = STARTER;
  return { tier, userId: user.id, email: user.email, planExpiresAt: until || null };
}

/** Pages this account has been given this month (successful generations only). */
export async function accountUsage(db, userId) {
  const month = nowIso().slice(0, 7);
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM ai_events WHERE month = ? AND user_id = ? AND ok = 1")
    .bind(month, userId)
    .first();
  return Number(row?.n || 0);
}

/** One row per attempt, successful or not. Never throws: metrics cannot break a page. */
export async function recordEvent(env, event) {
  const db = env && env.DB;
  if (!db) return;
  const at = nowIso();
  try {
    await db
      .prepare(
        "INSERT INTO ai_events (id, created_at, day, month, ip_hash, user_id, tier, provider, model, prompt_tokens, completion_tokens, cost_usd, ms, ok, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        crypto.randomUUID(),
        at,
        at.slice(0, 10),
        at.slice(0, 7),
        event.ipHash || null,
        event.userId || null,
        event.tier || FREE,
        event.provider || "openrouter",
        String(event.model || "").slice(0, 120),
        Number(event.usage && event.usage.prompt_tokens) || null,
        Number(event.usage && event.usage.completion_tokens) || null,
        event.cost == null ? null : Number(event.cost),
        Math.max(0, Math.round(Number(event.ms) || 0)),
        event.ok ? 1 : 0,
        event.error ? String(event.error).slice(0, 300) : null,
      )
      .run();
  } catch (err) {
    console.error("gateway: could not record the event:", err && err.message ? err.message : err);
  }
}

/** GET /api/gateway/me, GET /api/gateway/metrics, GET /api/gateway/abuse, POST /api/gateway/plan. */
export async function handleGateway(request, env, url) {
  const db = env.DB;
  if (!db) return fail(503, "not_connected", "This site is not connected to its database yet.");
  const path = url.pathname.replace(/^\/api\/gateway\/?/, "").replace(/\/$/, "");

  if (path === "me") {
    const identity = await resolveIdentity(request, db);
    const plan = planFor(env, identity.tier);
    return json({
      signed_in: !!identity.userId,
      tier: identity.tier,
      models: plan.models,
      plan: { period: plan.period, limit: plan.limit },
      expires_at: identity.planExpiresAt || null,
      used: identity.userId ? await accountUsage(db, identity.userId) : null,
    });
  }

  if (path === "metrics") {
    const allowed = adminOnly(request, env, "read gateway metrics");
    if (allowed !== true) return allowed;
    const days = Math.min(Math.max(Number(url.searchParams.get("days")) || 7, 1), 90);
    const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
    const totals = await db
      .prepare(
        "SELECT COUNT(*) AS calls, SUM(CASE WHEN ok = 1 THEN 1 ELSE 0 END) AS pages, SUM(COALESCE(cost_usd, 0)) AS spend FROM ai_events WHERE day >= ?",
      )
      .bind(since)
      .first();
    const tiers = await db
      .prepare(
        "SELECT tier, COUNT(*) AS calls, SUM(CASE WHEN ok = 1 THEN 1 ELSE 0 END) AS pages, SUM(COALESCE(cost_usd, 0)) AS spend FROM ai_events WHERE day >= ? GROUP BY tier",
      )
      .bind(since)
      .all();
    const models = await db
      .prepare(
        "SELECT model, COUNT(*) AS calls, SUM(CASE WHEN ok = 1 THEN 1 ELSE 0 END) AS pages, SUM(COALESCE(cost_usd, 0)) AS spend, AVG(ms) AS avg_ms FROM ai_events WHERE day >= ? GROUP BY model ORDER BY calls DESC",
      )
      .bind(since)
      .all();
    const perDay = await db
      .prepare(
        "SELECT day, COUNT(*) AS calls, SUM(CASE WHEN ok = 1 THEN 1 ELSE 0 END) AS pages, SUM(COALESCE(cost_usd, 0)) AS spend FROM ai_events WHERE day >= ? GROUP BY day ORDER BY day DESC",
      )
      .bind(since)
      .all();
    return json({
      days,
      since,
      totals: {
        calls: Number(totals?.calls || 0),
        pages: Number(totals?.pages || 0),
        spend: Number(totals?.spend || 0),
      },
      tiers: tiers.results || [],
      models: models.results || [],
      days_detail: perDay.results || [],
    });
  }

  // Who is behind the accounts that keep arriving from new addresses.
  if (path === "abuse") {
    const allowed = adminOnly(request, env, "read the fraud signals");
    if (allowed !== true) return allowed;
    const days = Math.min(Math.max(Number(url.searchParams.get("days")) || 14, 1), 90);
    return json(await linkReport(db, days));
  }

  if (path === "plan") {
    const allowed = adminOnly(request, env, "change a plan");
    if (allowed !== true) return allowed;
    if (request.method !== "POST") return fail(405, "method_not_allowed", "Use POST.");
    let body = {};
    try {
      body = await request.json();
    } catch {
      return fail(400, "invalid_json", "Send a JSON body.");
    }
    const email = String(body.email || "").trim().toLowerCase();
    const plan = String(body.plan || "").trim().toLowerCase();
    if (![FREE, STARTER, PRO].includes(plan)) return fail(400, "unknown_plan", `Plan must be ${FREE}, ${STARTER} or ${PRO}.`);
    const user = await db.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
    if (!user) return fail(404, "not_found", "No account with that email.");
    await db.prepare("UPDATE users SET plan = ? WHERE id = ?").bind(plan, user.id).run();
    return json({ ok: true, email, plan });
  }

  return fail(404, "not_found", "No such gateway endpoint.");
}
