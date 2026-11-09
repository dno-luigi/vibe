// Charging without a processor, and without a ledger.
//
// A person sends money on Cash App or Chime, the owner sees it arrive and marks
// it received, and the plan runs from that moment. One table, one decision:
//
//   POST /api/billing/pay       the buyer books a plan and says how they paid
//   POST /api/billing/paid      (owner) money arrived → plan live for a month
//   GET  /api/billing/payments  (owner) the queue to check against your history
//
// Prices are rows in plan_prices, so a change does not need a deploy. Contributor
// money goes out the same two channels: tax status is recorded, then a payout.
import { findUserBySession } from "./auth.js";
import { adminOnly, fail, json, nowIso, readBody, sessionToken } from "./util.js";

const METHODS = { cashapp: "Cash App", chime: "Chime" };
const MIN_CASH_CENTS = 2500;

function money(cents) {
  return `$${(Number(cents || 0) / 100).toFixed(2)}`;
}

/** Where money should be sent, from secrets. No handle configured, no selling. */
function paymentMethods(env) {
  const list = [];
  const cashapp = String(env.CASHAPP_TAG || "").trim();
  const chime = String(env.CHIME_TAG || "").trim();
  if (cashapp) list.push({ id: "cashapp", name: METHODS.cashapp, handle: cashapp });
  if (chime) list.push({ id: "chime", name: METHODS.chime, handle: chime });
  return list;
}

/** A paid period starts now or extends the one already running. */
function extend(until, months) {
  const base = until && String(until) > nowIso() ? new Date(until) : new Date();
  base.setUTCMonth(base.getUTCMonth() + Math.max(1, Number(months) || 1));
  return base.toISOString();
}

export async function handleBilling(request, env, url) {
  const db = env.DB;
  if (!db) return fail(503, "not_connected", "This site is not connected to its database yet.");
  const path = url.pathname.replace(/^\/api\/billing\/?/, "").replace(/\/+$/, "");
  const body = request.method === "POST" ? await readBody(request) : {};
  const user = await findUserBySession(db, sessionToken(request));

  // Public on purpose: a buyer needs the price and the handle before signing in,
  // and the QR code is drawn from this on the pricing page itself.
  if (path === "methods") {
    const methods = paymentMethods(env);
    if (!methods.length) {
      return fail(503, "payment_not_configured", "Set CASHAPP_TAG or CHIME_TAG so buyers know where to send money.");
    }
    const prices = await db
      .prepare(
        "SELECT plan, price_cents, period_months FROM plan_prices WHERE active = 1 AND price_cents > 0 ORDER BY price_cents",
      )
      .all();
    return json({ prices: prices.results || [], methods, min_cents: MIN_CASH_CENTS });
  }

  if (!path || path === "me") {
    if (!user) return fail(401, "sign_in_required", "Sign in to see your plan.");
    const prices = await db
      .prepare("SELECT plan, price_cents, period_months FROM plan_prices WHERE active = 1 ORDER BY price_cents")
      .all();
    const recent = await db
      .prepare("SELECT plan, amount_cents, method, reference, status, created_at, paid_at FROM payments WHERE user_id = ? ORDER BY created_at DESC LIMIT 10")
      .bind(user.id)
      .all();
    return json({
      plan: user.plan || "starter",
      plan_expires_at: user.plan_expires_at || null,
      prices: prices.results || [],
      methods: paymentMethods(env),
      recent: recent.results || [],
    });
  }

  if (path === "pay") {
    if (request.method !== "POST") return fail(405, "method_not_allowed", "Use POST.");
    if (!user) return fail(401, "sign_in_required", "Sign in before paying.");
    const methods = paymentMethods(env);
    if (!methods.length) {
      return fail(503, "payment_not_configured", "Set CASHAPP_TAG or CHIME_TAG as a secret so buyers know where to send money.");
    }
    const plan = String(body.plan || "").trim().toLowerCase();
    const price = await db
      .prepare("SELECT plan, price_cents, period_months FROM plan_prices WHERE plan = ? AND active = 1")
      .bind(plan)
      .first();
    if (!price) return fail(400, "unknown_plan", "That plan is not for sale.");
    if (Number(price.price_cents) <= 0) return fail(400, "plan_is_free", "That plan does not need a payment.");
    const method = String(body.method || methods[0].id).trim().toLowerCase();
    const target = methods.find((entry) => entry.id === method);
    if (!target) return fail(400, "unknown_method", `Use one of ${methods.map((entry) => entry.id).join(", ")}.`);

    const reference = String(body.reference || "").trim().slice(0, 120);
    const note = String(body.note || "").trim().slice(0, 200);
    const id = crypto.randomUUID();
    await db
      .prepare(
        "INSERT INTO payments (id, created_at, user_id, plan, amount_cents, method, reference, note, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')",
      )
      .bind(id, nowIso(), user.id, plan, Number(price.price_cents), method, reference || user.email, note || null)
      .run();
    return json(
      {
        payment: { id, plan, amount_cents: Number(price.price_cents), method, status: "pending" },
        instructions: `Send ${money(price.price_cents)} on ${target.name} to ${target.handle} and put your email in the note. The plan starts as soon as it is marked received.`,
      },
      201,
    );
  }

  // Everything past here is the owner's.
  const allowed = adminOnly(request, env, "read or confirm payments");
  if (allowed !== true) return allowed;
  if (request.method === "GET" && path !== "payments") return fail(405, "method_not_allowed", "Use POST.");

  if (path === "payments") {
    const status = String(url.searchParams.get("status") || "pending").slice(0, 12);
    const query =
      status === "all"
        ? "SELECT p.*, u.email FROM payments p LEFT JOIN users u ON u.id = p.user_id ORDER BY p.created_at DESC LIMIT 100"
        : "SELECT p.*, u.email FROM payments p LEFT JOIN users u ON u.id = p.user_id WHERE p.status = ? ORDER BY p.created_at DESC LIMIT 100";
    const { results } = status === "all" ? await db.prepare(query).all() : await db.prepare(query).bind(status).all();
    return json({ payments: results || [] });
  }

  if (path === "paid") {
    const row = await db.prepare("SELECT * FROM payments WHERE id = ?").bind(String(body.id || "")).first();
    if (!row) return fail(404, "not_found", "No such payment.");
    if (row.status !== "pending") return fail(409, "already_decided", "That payment was already decided.");
    const price = await db
      .prepare("SELECT period_months FROM plan_prices WHERE plan = ?")
      .bind(row.plan)
      .first();
    const userRow = await db.prepare("SELECT plan_expires_at FROM users WHERE id = ?").bind(row.user_id).first();
    const expiresAt = extend(userRow?.plan_expires_at, price?.period_months || 1);
    await db.prepare("UPDATE payments SET status = 'paid', paid_at = ? WHERE id = ?").bind(nowIso(), row.id).run();
    await db.prepare("UPDATE users SET plan = ?, plan_expires_at = ? WHERE id = ?").bind(row.plan, expiresAt, row.user_id).run();
    return json({ payment: { ...row, status: "paid" }, plan: row.plan, plan_expires_at: expiresAt });
  }

  if (path === "tax") {
    const email = String(body.email || "").trim().toLowerCase();
    const status = ["none", "submitted", "verified"].includes(String(body.tax_status)) ? String(body.tax_status) : "verified";
    const userRow = await db.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
    if (!userRow) return fail(404, "not_found", "No account with that email.");
    const contributor = await db.prepare("SELECT id FROM contributors WHERE user_id = ?").bind(userRow.id).first();
    if (!contributor) return fail(404, "not_enrolled", "That account has not joined the contributor program.");
    await db.prepare("UPDATE contributors SET tax_status = ? WHERE id = ?").bind(status, contributor.id).run();
    return json({ email, tax_status: status });
  }

  if (path === "payout") {
    const email = String(body.email || "").trim().toLowerCase();
    const userRow = await db.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
    if (!userRow) return fail(404, "not_found", "No account with that email.");
    const contributor = await db.prepare("SELECT * FROM contributors WHERE user_id = ?").bind(userRow.id).first();
    if (!contributor) return fail(404, "not_enrolled", "That account has not joined the contributor program.");
    if (String(contributor.tax_status) !== "verified") {
      return fail(
        403,
        "tax_info_required",
        "A W-9 or W-8BEN has to be on file before money leaves: mark it verified with /api/billing/tax first.",
      );
    }
    const available = Number(contributor.balance_cents || 0);
    const cents = Math.round(Number(body.cents || available));
    if (cents <= 0) return fail(400, "nothing_to_pay", "That contributor has no balance to pay out.");
    if (cents > available) return fail(400, "over_balance", `That contributor only has ${money(available)}.`);
    if (cents < MIN_CASH_CENTS) return fail(400, "below_minimum", `Payouts start at ${money(MIN_CASH_CENTS)}.`);
    const method = String(body.method || "cashapp").trim().toLowerCase();
    if (!METHODS[method]) return fail(400, "unknown_method", "Use cashapp or chime.");
    const destination = String(body.destination || "").trim().slice(0, 120);
    if (!destination) return fail(400, "missing_destination", "Say where the money is going.");
    await db
      .prepare("INSERT INTO payouts (id, created_at, user_id, cents, method, destination, status, note) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?)")
      .bind(crypto.randomUUID(), nowIso(), userRow.id, cents, method, destination, String(body.note || "").slice(0, 200))
      .run();
    await db
      .prepare("INSERT INTO credit_ledger (id, contributor_id, created_at, kind, cents, note) VALUES (?, ?, ?, 'cash_payout', ?, ?)")
      .bind(crypto.randomUUID(), contributor.id, nowIso(), -cents, `${method} to ${destination}`)
      .run();
    await db.prepare("UPDATE contributors SET balance_cents = balance_cents - ? WHERE id = ?").bind(cents, contributor.id).run();
    return json({ email, cents, method, destination, status: "queued" });
  }

  return fail(404, "not_found", "No such billing endpoint.");
}
