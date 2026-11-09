// The template library: every eligible generated page, reduced to a design, and
// the ledger that pays the people who contributed one.
//
// A stored template is never the page someone wrote. Text becomes slots
// ({{headline}}, {{bullet}}), links and images are dropped, class and id names
// become positional (c1, c2, …), colours and fonts become placeholders, and
// inline styles are removed. What is stored is the design without its copy.
//
// The design repeats, deliberately. Everyone who picks a template gets the same
// layout and the same class names, with their own palette dropped into the tone
// placeholders — that repetition is what makes a returning account recognisable.
// The exact signature of the contributed page is kept privately for that check
// (see abuse.js) and never appears in a response.
//
// Bodies live in the r2 bucket (`templates/<id>.json`), so D1 only carries the
// metadata, the hash and the counts.
import { findUserBySession } from "./auth.js";
import { paletteSignature, styleSignature } from "./abuse.js";
import { sha256Hex } from "./crypto.js";
import { adminOnly, fail, json, nowIso, sessionToken } from "./util.js";

const TERMS_VERSION = "2026-11-07";
const MIN_CASH_CENTS = 2500;

const ARCHETYPES = [
  ["menu", /menu|restaurant|cafe|café|coffee|bakery|food|dish/i],
  ["event", /wedding|event page|invitation|invite|conference|party/i],
  ["product", /product|waitlist|launch|preorder|pre-order|saas|app\b/i],
  ["portfolio", /portfolio|photograph|designer|illustrator|studio|freelanc/i],
  ["link-in-bio", /link in bio|linktree|links page|all my links/i],
  ["property", /property|listing|apartment|for rent|real estate/i],
  ["service", /booking|appointment|salon|barber|clinic|dentist|consult/i],
  ["nonprofit", /charity|nonprofit|non-profit|donate|fundrais/i],
  ["blog", /blog|journal|newsletter|essay|article/i],
];

const SAMPLE = {
  headline: "Your page title",
  section: "What to know",
  bullet: "A detail worth showing",
  paragraph: "One clear sentence about this page.",
  quote: "A short quote that fits the page.",
  link: "Get in touch",
  slot: "Text",
};

// A template's layout is shared; the palette is the caller's. These are the
// fallbacks when a site has no palette of its own yet.
const VIBE_TONES = {
  "dark-neon": ["#0d0d10", "#f5f5f7", "#b8ff2e", "#1d1d22"],
  "minimal-light": ["#ffffff", "#18181b", "#2563eb", "#f4f4f5"],
  "editorial-warm": ["#f7f1e6", "#241d16", "#b4471f", "#e8dcc8"],
  "bold-brutalist": ["#f5f5f0", "#111111", "#ff3b00", "#e4e4dc"],
};
const FALLBACK_TONES = ["#0f1115", "#f4f6f8", "#7c5cff", "#1b1f27"];
const FONT_STACKS = [
  "Inter, system-ui, -apple-system, sans-serif",
  "Georgia, 'Times New Roman', serif",
  "Poppins, system-ui, sans-serif",
  "'IBM Plex Mono', ui-monospace, monospace",
  "'Helvetica Neue', Arial, sans-serif",
];

export function archetypeOf(prompt, layout) {
  const text = `${prompt} ${layout}`;
  for (const [name, pattern] of ARCHETYPES) if (pattern.test(text)) return name;
  return "landing";
}

// Belt and braces after abstraction: emails, links, phone-like runs, handles,
// street addresses and postcodes. Names inside prose disappear with the prose.
const SCRUBS = [
  [/[\w.+-]+@[\w-]+\.[\w.-]{2,}/g, "[email]"],
  [/https?:\/\/\S+/g, "[link]"],
  [/\+?\d[\d\s().-]{7,}\d/g, "[number]"],
  [/(^|\s)@[A-Za-z0-9_]{2,32}/g, "$1[handle]"],
  [
    /\b\d{1,5}\s+[A-Za-z][A-Za-z]+(?:\s+[A-Za-z]+){0,2}\s+(?:Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Drive|Dr|Boulevard|Blvd)\b/gi,
    "[address]",
  ],
  [/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/g, "[postcode]"],
];

export function scrub(text) {
  let out = String(text || "");
  for (const [pattern, tag] of SCRUBS) out = out.replace(pattern, tag);
  return out;
}

/** Positional names for every class and id, shared by the markup and the styles. */
function classMap() {
  const names = new Map();
  return {
    name(value) {
      const key = String(value).trim();
      if (!key) return "";
      if (!names.has(key)) names.set(key, `c${names.size + 1}`);
      return names.get(key);
    },
  };
}

/** Markdown reduced to its structure: headings, bullets, quotes and paragraphs. */
function abstractMarkdown(markdown) {
  return scrub(markdown)
    .split("\n")
    .map((line) => {
      const text = line.trim();
      if (!text) return "";
      if (/^#\s/.test(text)) return "# {{headline}}";
      if (/^#{2,6}\s/.test(text)) return "## {{section}}";
      if (/^[-*+]\s/.test(text)) return "- {{bullet}}";
      if (/^\d+\.\s/.test(text)) return "1. {{bullet}}";
      if (/^>\s/.test(text)) return "> {{quote}}";
      if (/^!\[/.test(text)) return "";
      if (/^\[.*\]\(.*\)/.test(text)) return "[{{link}}](#)";
      return "{{paragraph}}";
    })
    .filter(Boolean)
    .join("\n");
}

/**
 * Raw HTML kept as tags, with every text node, link target, inline style and
 * original class name removed. A brand living in `class="bean-club-hero"` does
 * not survive this: the selector becomes `.c4`.
 */
function abstractHtml(html, map) {
  return scrub(html)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s(?:src|srcset|href|action|poster|style|data-[\w-]+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s(?:class|id|for|aria-labelledby|aria-describedby|aria-controls)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, (match, raw) => {
      const attr = /^\s*([a-z-]+)/i.exec(match)[1].toLowerCase();
      const value = String(raw).replace(/^["']|["']$/g, "");
      const mapped = value
        .split(/\s+/)
        .filter(Boolean)
        .map((token) => map.name(token))
        .join(" ");
      return mapped ? ` ${attr}="${mapped}"` : "";
    })
    .replace(/\s(?:alt|title|placeholder|aria-label|value)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/<(script|style|iframe|video|audio)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<(img|input|source|track|link|meta)\b[^>]*>/gi, "")
    .replace(/>([^<]+)</g, (match, text) => (text.trim() ? ">{{slot}}<" : match))
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/**
 * CSS reduced to a design: colours and fonts become placeholders and every
 * selector moves onto the positional class names, so what is left describes
 * layout and behaviour without describing anyone's brand.
 */
function abstractCss(raw, map) {
  const tones = new Map();
  let fonts = 0;
  const tone = (value) => {
    const key = String(value).trim().toLowerCase();
    if (!tones.has(key)) tones.set(key, `var(--tone-${tones.size + 1})`);
    return tones.get(key);
  };
  return String(raw || "")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/@import[^;]*;/gi, "")
    .replace(/url\([^)]*\)/gi, "none")
    .replace(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/gi, (value) => tone(value))
    .replace(/(font-family\s*:\s*)([^;}]+)/gi, (match, prop) => `${prop}var(--font-${++fonts})`)
    .replace(/([.#])([A-Za-z_][\w-]*)/g, (match, sigil, name) => `${sigil}${map.name(name)}`)
    .replace(/\s+/g, " ")
    .trim();
}

/** 0..1, with the reasons it lost points (kept for the console, not the user). */
export function scoreTemplate({ css, layout }) {
  const reasons = [];
  let score = 0;
  if (/@media[^{]*\((?:max|min)-width/i.test(css)) score += 0.3;
  else reasons.push("no width breakpoint");
  if (!/width\s*:\s*(?:[4-9]\d\d|\d{4,})px/i.test(css)) score += 0.2;
  else reasons.push("fixed wide element");
  if (/var\(--/.test(css)) score += 0.2;
  else reasons.push("no variables");
  if ((layout.match(/\{\{/g) || []).length >= 3) score += 0.2;
  else reasons.push("too few slots");
  if (/prefers-reduced-motion/.test(css)) score += 0.1;
  else reasons.push("no reduced-motion path");
  return { score: Math.round(score * 100) / 100, reasons };
}

export function parsePage(text) {
  const raw = String(text || "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(raw.slice(start, end + 1));
    return {
      title: String(obj.title || "").slice(0, 80),
      markdown: String(obj.markdown || ""),
      html: String(obj.html || ""),
      css: String(obj.css || ""),
    };
  } catch {
    return null;
  }
}

/** Whether this generation may be contributed, and under whose name. */
export async function shouldCapture(env, db, identity) {
  if (!db) return { ok: false };
  if (identity.userId) {
    const row = await db
      .prepare("SELECT id, credit_line FROM contributors WHERE user_id = ?")
      .bind(identity.userId)
      .first();
    if (row) return { ok: true, contributorId: row.id, creditMode: row.credit_line ? "named" : "anonymous" };
  }
  if (identity.tier === "starter") return { ok: true, contributorId: null, creditMode: "anonymous" };
  if (identity.tier === "free" && String(env.TEMPLATES_ANONYMOUS || "").toLowerCase() === "on") {
    return { ok: true, contributorId: null, creditMode: "anonymous" };
  }
  return { ok: false };
}

const bodyKey = (id) => `templates/${id}.json`;

/** Keep the body in R2; if the binding or the write is unavailable, D1 holds it. */
async function saveBody(env, id, css, layout) {
  const bucket = env.R2 || env.VIBER || env.r2;
  if (bucket) {
    try {
      await bucket.put(bodyKey(id), JSON.stringify({ css, layout }));
      return { css: "", layout: "" };
    } catch (err) {
      console.error("templates: r2 write failed, keeping the body in D1:", err && err.message ? err.message : err);
    }
  }
  return { css, layout };
}

async function loadBody(env, row) {
  if (row.css || row.layout) return { css: row.css || "", layout: row.layout || "" };
  const bucket = env.R2 || env.VIBER || env.r2;
  if (!bucket) return { css: "", layout: "" };
  try {
    const object = await bucket.get(bodyKey(row.id));
    if (!object) return { css: "", layout: "" };
    const data = await object.json();
    return { css: String(data.css || ""), layout: String(data.layout || "") };
  } catch (err) {
    console.error("templates: could not read the body from r2:", err && err.message ? err.message : err);
    return { css: "", layout: "" };
  }
}

/** Store one page as a template. Returns { id, created } or null. */
export async function captureTemplate(env, { page, prompt, vibe, contributorId, creditMode, styleSig, paletteSig, promptSig }) {
  const db = env && env.DB;
  if (!db || !page) return null;

  const map = classMap();
  const layout = [abstractMarkdown(page.markdown || ""), abstractHtml(page.html || "", map)].filter(Boolean).join("\n");
  const css = abstractCss(page.css, map);
  const { score } = scoreTemplate({ css, layout });
  if (!layout || score < 0.6) return null;

  // The hash is over the design, so two people who reach the same shape share a
  // row: the second one bumps `seen` instead of adding a near-duplicate.
  const structureHash = await sha256Hex(`${layout}\n${css}`);
  const exact = styleSig || (await styleSignature(page.css));
  const palette = paletteSig || (await paletteSignature(page.css));
  const mode = creditMode || (contributorId ? "named" : "anonymous");
  const id = crypto.randomUUID();
  const body = await saveBody(env, id, css, layout);

  try {
    const inserted = await db
      .prepare(
        "INSERT OR IGNORE INTO templates (id, created_at, archetype, vibe, structure_hash, tokens, css, layout, quality, contributor_id, status, style_sig, palette_sig, prompt_sig, seen, credit_mode) VALUES (?, ?, ?, ?, ?, '{}', ?, ?, ?, ?, 'active', ?, ?, ?, 1, ?)",
      )
      .bind(
        id,
        nowIso(),
        archetypeOf(prompt, layout),
        String(vibe || "").slice(0, 40),
        structureHash,
        body.css.slice(0, 40_000),
        body.layout.slice(0, 40_000),
        score,
        contributorId || null,
        exact || null,
        palette || null,
        promptSig || null,
        mode,
      )
      .run();
    if (Number(inserted?.meta?.changes || 0) > 0) return { id, created: true };
    const existing = await db.prepare("SELECT id FROM templates WHERE structure_hash = ?").bind(structureHash).first();
    if (!existing) return null;
    await db.prepare("UPDATE templates SET seen = seen + 1 WHERE id = ?").bind(existing.id).run();
    return { id: existing.id, created: false };
  } catch (err) {
    console.error("templates: capture failed:", err && err.message ? err.message : err);
    return null;
  }
}

export function fillSlots(layout) {
  return String(layout || "").replace(/\{\{(\w+)\}\}/g, (_, key) => SAMPLE[key] || SAMPLE.slot);
}

/** The caller's palette, or the fallback for the vibe when they haven't chosen one. */
function tonesFor(vibe, tokens) {
  if (tokens && (tokens.bg || tokens.ink || tokens.accent || tokens.surface)) {
    const tones = [tokens.bg, tokens.ink, tokens.accent, tokens.surface].filter(Boolean).map(String);
    if (tones.length) return tones;
  }
  return VIBE_TONES[vibe] || FALLBACK_TONES;
}

/** Drop a palette into the placeholders. The layout itself is never touched. */
function materialize(css, tones) {
  return String(css || "")
    .replace(/var\(--tone-(\d+)\)/g, (match, index) => tones[(Number(index) - 1) % tones.length])
    .replace(/var\(--font-(\d+)\)/g, (match, index) => FONT_STACKS[(Number(index) - 1) % FONT_STACKS.length]);
}

function creditOf(row, forPages) {
  if (row.credit_mode === "anonymous" || !row.credit_line) return "";
  if (forPages && row.credit_mode !== "named") return "";
  return row.display_name || "";
}

function shape(row, body) {
  if (!row) return null;
  let tokens = {};
  try {
    tokens = JSON.parse(row.tokens || "{}");
  } catch {
    tokens = {};
  }
  return {
    id: row.id,
    archetype: row.archetype,
    vibe: row.vibe,
    css: body.css,
    layout: body.layout,
    tokens,
    quality: Number(row.quality || 0),
    uses: Number(row.uses || 0),
    credit: creditOf(row, false),
  };
}

/** GET /api/gateway/templates, POST /api/gateway/templates/use, /api/gateway/contributor. */
export async function handleTemplates(request, env, url) {
  const db = env.DB;
  if (!db) return fail(503, "not_connected", "This site is not connected to its database yet.");
  const user = await findUserBySession(db, sessionToken(request));
  const path = url.pathname.replace(/^\/api\/gateway\/?/, "").replace(/\/$/, "");
  const parts = path.split("/");
  const verb = parts[1] || "";

  if (parts[0] === "templates") {
    if (!user) return fail(401, "sign_in_required", "Sign in to browse the template library.");

    if (verb === "use") {
      if (request.method !== "POST") return fail(405, "method_not_allowed", "Use POST.");
      let body = {};
      try {
        body = await request.json();
      } catch {
        return fail(400, "invalid_json", "Send a JSON body.");
      }
      const row = await db
        .prepare(
          "SELECT t.*, c.display_name, c.credit_line FROM templates t LEFT JOIN contributors c ON c.id = t.contributor_id WHERE t.id = ? AND t.status = 'active'",
        )
        .bind(String(body.id || ""))
        .first();
      if (!row) return fail(404, "not_found", "That template is no longer available.");

      const stored = await loadBody(env, row);
      const palette = (body.tokens && typeof body.tokens === "object" ? body.tokens : null) || row.tokens;
      let tokens = {};
      try {
        tokens = typeof palette === "string" ? JSON.parse(palette || "{}") : palette || {};
      } catch {
        tokens = {};
      }
      const css = materialize(stored.css, tonesFor(row.vibe, tokens));

      const paid = String(user.plan || "").toLowerCase() === "pro" ? 1 : 0;
      await db.prepare("UPDATE templates SET uses = uses + 1 WHERE id = ?").bind(row.id).run();
      await db
        .prepare("INSERT INTO template_uses (id, template_id, user_id, paid, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(crypto.randomUUID(), row.id, user.id, paid, nowIso())
        .run();
      return json({
        template: { ...shape(row, { ...stored, css }), credit: creditOf(row, true) },
        markdown: fillSlots(stored.layout),
      });
    }

    if (request.method !== "GET") return fail(405, "method_not_allowed", "Use GET.");
    const archetype = String(url.searchParams.get("archetype") || "").slice(0, 40);
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 24, 1), 60);
    const query =
      "SELECT t.*, c.display_name, c.credit_line FROM templates t LEFT JOIN contributors c ON c.id = t.contributor_id WHERE t.status = 'active'" +
      (archetype ? " AND t.archetype = ?" : "") +
      " ORDER BY t.quality DESC, t.seen DESC, t.uses DESC LIMIT ?";
    const statement = db.prepare(query);
    const { results } = archetype ? await statement.bind(archetype, limit).all() : await statement.bind(limit).all();
    const rows = results || [];
    const bodies = await Promise.all(rows.map((row) => loadBody(env, row)));
    return json({ templates: rows.map((row, index) => shape(row, bodies[index])) });
  }

  if (parts[0] === "contributor") {
    if (!user) return fail(401, "sign_in_required", "Sign in to join the contributor program.");

    if (verb === "accrue") {
      const allowed = adminOnly(request, env, "close a royalty month");
      if (allowed !== true) return allowed;
      if (request.method !== "POST") return fail(405, "method_not_allowed", "Use POST.");
      let body = {};
      try {
        body = await request.json();
      } catch {
        return fail(400, "invalid_json", "Send a JSON body.");
      }
      return closeMonth(db, String(body.month || nowIso().slice(0, 7)).slice(0, 7), Math.max(0, Math.round(Number(body.pool_cents) || 0)));
    }

    const contributor = await db.prepare("SELECT * FROM contributors WHERE user_id = ?").bind(user.id).first();

    if (verb === "enroll") {
      if (request.method !== "POST") return fail(405, "method_not_allowed", "Use POST.");
      let body = {};
      try {
        body = await request.json();
      } catch {
        return fail(400, "invalid_json", "Send a JSON body.");
      }
      const displayName = String(body.display_name || "").trim().slice(0, 60);
      const creditLine = body.credit_line === false ? 0 : 1;
      if (contributor) {
        await db
          .prepare("UPDATE contributors SET display_name = ?, credit_line = ?, terms_version = ? WHERE id = ?")
          .bind(displayName, creditLine, TERMS_VERSION, contributor.id)
          .run();
      } else {
        await db
          .prepare(
            "INSERT INTO contributors (id, user_id, display_name, credit_line, tax_status, balance_cents, terms_version, created_at) VALUES (?, ?, ?, ?, 'none', 0, ?, ?)",
          )
          .bind(crypto.randomUUID(), user.id, displayName, creditLine, TERMS_VERSION, nowIso())
          .run();
      }
      const next = await db.prepare("SELECT * FROM contributors WHERE user_id = ?").bind(user.id).first();
      return json({ contributor: publicContributor(next) });
    }

    if (verb === "redeem") {
      if (request.method !== "POST") return fail(405, "method_not_allowed", "Use POST.");
      if (!contributor) return fail(404, "not_enrolled", "Join the contributor program first.");
      let body = {};
      try {
        body = await request.json();
      } catch {
        return fail(400, "invalid_json", "Send a JSON body.");
      }
      const action = String(body.action || "credit");
      const balance = Number(contributor.balance_cents || 0);

      if (action === "credit") {
        if (balance <= 0) return fail(400, "nothing_to_redeem", "There are no credits to spend yet.");
        await db
          .prepare("INSERT INTO credit_ledger (id, contributor_id, created_at, kind, cents, note) VALUES (?, ?, ?, 'redeem_credit', ?, ?)")
          .bind(crypto.randomUUID(), contributor.id, nowIso(), -balance, "applied to subscription")
          .run();
        await db.prepare("UPDATE contributors SET balance_cents = 0 WHERE id = ?").bind(contributor.id).run();
        return json({ spent_cents: balance, applied_to: "subscription" });
      }

      if (action === "cash") {
        // The cash door: closed until tax onboarding is verified, by design.
        if (String(contributor.tax_status) !== "verified") {
          return fail(
            403,
            "tax_info_required",
            "Cash payouts need tax onboarding first: a W-9 if you are in the United States, a W-8BEN if you are outside it, plus a payout account. Until that is done your balance stays as credits you can spend on subscription months.",
          );
        }
        if (balance < MIN_CASH_CENTS) {
          return fail(400, "below_minimum", "Cash payouts start at $25. Your balance stays as credits until then.");
        }
        await db
          .prepare("INSERT INTO credit_ledger (id, contributor_id, created_at, kind, cents, note) VALUES (?, ?, ?, 'cash_request', ?, ?)")
          .bind(crypto.randomUUID(), contributor.id, nowIso(), -balance, "awaiting payout")
          .run();
        await db.prepare("UPDATE contributors SET balance_cents = 0 WHERE id = ?").bind(contributor.id).run();
        return json({ requested_cents: balance, status: "pending_tax_and_payout" });
      }

      return fail(400, "unknown_action", 'Use action "credit" or "cash".');
    }

    if (request.method !== "GET") return fail(405, "method_not_allowed", "Use GET.");
    const stats = contributor
      ? await db
          .prepare("SELECT COUNT(*) AS n, COALESCE(SUM(uses), 0) AS uses FROM templates WHERE contributor_id = ? AND status = 'active'")
          .bind(contributor.id)
          .first()
      : null;
    const recent = contributor
      ? await db
          .prepare("SELECT archetype, quality, uses, created_at FROM templates WHERE contributor_id = ? ORDER BY created_at DESC LIMIT 10")
          .bind(contributor.id)
          .all()
      : { results: [] };
    return json({
      contributor: publicContributor(contributor),
      templates: Number(stats?.n || 0),
      uses: Number(stats?.uses || 0),
      recent: recent.results || [],
      terms_version: TERMS_VERSION,
    });
  }

  return fail(404, "not_found", "No such template endpoint.");
}

function publicContributor(row) {
  if (!row) return null;
  return {
    display_name: row.display_name,
    credit_line: !!row.credit_line,
    tax_status: row.tax_status,
    balance_cents: Number(row.balance_cents || 0),
    terms_version: row.terms_version,
  };
}

/**
 * Close a royalty month: the pool is split across contributors by the share of
 * paid template uses they earned that month.
 */
async function closeMonth(db, month, poolCents) {
  if (!/^\d{4}-\d{2}$/.test(month)) return fail(400, "bad_month", "Use a month like 2026-11.");
  if (poolCents <= 0) return fail(400, "bad_pool", "The pool must be more than zero.");
  const { results } = await db
    .prepare(
      "SELECT t.contributor_id AS contributor_id, COUNT(*) AS uses FROM template_uses u JOIN templates t ON t.id = u.template_id WHERE u.paid = 1 AND u.created_at LIKE ? AND t.contributor_id IS NOT NULL GROUP BY t.contributor_id",
    )
    .bind(`${month}%`)
    .all();
  const rows = results || [];
  const total = rows.reduce((sum, row) => sum + Number(row.uses || 0), 0);
  if (!total) return json({ month, pool_cents: poolCents, distributed_cents: 0, contributors: 0 });

  let distributed = 0;
  for (const row of rows) {
    const share = Math.floor((poolCents * Number(row.uses || 0)) / total);
    if (share <= 0) continue;
    distributed += share;
    await db
      .prepare(
        "INSERT INTO royalty_events (id, created_at, month, template_id, contributor_id, paying_user_id, gross_cents, share_cents) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(crypto.randomUUID(), nowIso(), month, "month-close", row.contributor_id, "month-close", poolCents, share)
      .run();
    await db
      .prepare("INSERT INTO credit_ledger (id, contributor_id, created_at, kind, cents, note) VALUES (?, ?, ?, 'earn', ?, ?)")
      .bind(crypto.randomUUID(), row.contributor_id, nowIso(), share, `royalty pool ${month}`)
      .run();
    await db
      .prepare("UPDATE contributors SET balance_cents = balance_cents + ? WHERE id = ?")
      .bind(share, row.contributor_id)
      .run();
  }
  return json({ month, pool_cents: poolCents, distributed_cents: distributed, contributors: rows.length });
}
