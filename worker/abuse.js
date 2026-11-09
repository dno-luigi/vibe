// A VPN hands out a new address for free, so an address on its own is the wrong
// thing to count. A generation is measured against everything the request
// carries — the address, its block, the device id, the hosting network — and the
// page it produced carries the strongest signal of all: its own design.
//
// That design signature is why the template library is worth keeping. A new
// email and a new IP do not change someone's palette, their class names, or the
// brief they type, so accounts sharing a design share one free allowance and are
// flagged for review. The signature never leaves the server: it exists to stop
// people taking pages they did not pay for.
//
// The counts live in the VIBE KV namespace (one key per day per signal, 48 hour
// TTL) and D1 keeps only the audit row, so a free generation is a KV read rather
// than a database round trip.
import { sha256Hex } from "./crypto.js";
import { nowIso } from "./util.js";

// Hosting and VPN networks, matched against what Cloudflare knows about the
// connection (request.cf.asOrganization / cf.asn). A home connection never
// matches; a rented host almost always does.
const HOSTING = [
  "amazon",
  "aws",
  "google cloud",
  "microsoft azure",
  "azure",
  "oracle cloud",
  "digitalocean",
  "linode",
  "vultr",
  "hetzner",
  "ovh",
  "contabo",
  "leaseweb",
  "m247",
  "choopa",
  "colocrossing",
  "psychz",
  "hostinger",
  "nordvpn",
  "expressvpn",
  "surfshark",
  "cyberghost",
  "proton",
  "purevpn",
  "ipvanish",
  "mullvad",
  "private internet access",
  "torguard",
  "windscribe",
  "packet",
  "alibaba",
  "tencent",
  "gcore",
  "zenlayer",
  "vpn",
  "proxy",
  "hosting",
];

export function isHostingNetwork(organization, asn) {
  const text = `${organization || ""} ${asn || ""}`.toLowerCase();
  return HOSTING.some((needle) => text.includes(needle));
}

/** /24 for IPv4 and /48 for IPv6: a VPN usually rotates inside one of these. */
export function subnetOf(ip) {
  const value = String(ip || "").toLowerCase();
  if (value.includes(":")) {
    const groups = value.split(":").filter(Boolean).slice(0, 3);
    return groups.length ? `${groups.join(":")}::/48` : "local";
  }
  const parts = value.split(".");
  if (parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part))) {
    return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  }
  return "local";
}

/** Everything the request says about who is asking. Hashed, never stored raw. */
export async function signalsFor(request) {
  const cf = request.cf || {};
  const forwarded = String(request.headers.get("x-forwarded-for") || "").split(",")[0].trim();
  const ip = String(request.headers.get("cf-connecting-ip") || forwarded || "local").toLowerCase();
  const device = String(request.headers.get("x-wron-device") || "").trim().slice(0, 100);
  // What Cloudflare knows about the network is authoritative; a request that
  // names its own network only adds evidence, it never replaces the check.
  const organization = [cf.asOrganization, request.headers.get("x-as-organization")].filter(Boolean).join(" ");
  const asn = [cf.asn, request.headers.get("x-asn")].filter(Boolean).join(" ");
  return {
    ipHash: await sha256Hex(ip),
    subnet: await sha256Hex(subnetOf(ip)),
    device: device ? await sha256Hex(`device:${device}`) : "",
    asn,
    country: String(cf.country || request.headers.get("cf-ipcountry") || ""),
    proxy: isHostingNetwork(organization, asn),
  };
}

const COUNTER_TTL = 172_800; // two days: yesterday's keys expire on their own

function counterKeys(day, signals) {
  const keys = [`free:${day}:ip:${signals.ipHash}`];
  if (signals.subnet) keys.push(`free:${day}:net:${signals.subnet}`);
  if (signals.device) keys.push(`free:${day}:dev:${signals.device}`);
  return keys;
}

/**
 * Pages this visitor has had today, counted per signal. The largest count wins,
 * so changing the address keeps the device count and changing the device keeps
 * the address count.
 */
export async function freeUsage(env, db, day, signals) {
  const kv = env && env.VIBE;
  if (kv) {
    const values = await Promise.all(counterKeys(day, signals).map((key) => kv.get(key)));
    return Math.max(0, ...values.map((value) => Number(value) || 0));
  }
  if (!db) return 0;
  const row = await db
    .prepare(
      "SELECT SUM(CASE WHEN ip_hash = ? THEN 1 ELSE 0 END) AS by_ip, " +
        "SUM(CASE WHEN subnet = ? THEN 1 ELSE 0 END) AS by_subnet, " +
        "SUM(CASE WHEN device_hash = ? AND device_hash IS NOT NULL AND device_hash <> '' THEN 1 ELSE 0 END) AS by_device " +
        "FROM ai_usage WHERE day = ?",
    )
    .bind(signals.ipHash, signals.subnet, signals.device || "", day)
    .first();
  return Math.max(Number(row?.by_ip || 0), Number(row?.by_subnet || 0), Number(row?.by_device || 0));
}

export async function recordFreeUse(env, db, day, signals) {
  const kv = env && env.VIBE;
  if (kv) {
    await Promise.all(
      counterKeys(day, signals).map(async (key) => {
        const current = Number(await kv.get(key)) || 0;
        await kv.put(key, String(current + 1), { expirationTtl: COUNTER_TTL });
      }),
    );
  }
  if (!db) return;
  // The audit row survives the counter, so reviews still work after the TTL.
  await db
    .prepare(
      "INSERT INTO ai_usage (id, ip_hash, day, created_at, subnet, asn, device_hash, proxy) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      crypto.randomUUID(),
      signals.ipHash,
      day,
      nowIso(),
      signals.subnet,
      signals.asn || null,
      signals.device || null,
      signals.proxy ? 1 : 0,
    )
    .run();
}

/** The page's own CSS with whitespace and comments normalised: exact reuse. */
export async function styleSignature(css) {
  const normalised = String(css || "")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  return normalised ? sha256Hex(normalised) : "";
}

/** The colours and type a page chose: same taste, different copy. */
export async function paletteSignature(css) {
  const colours = [...String(css || "").matchAll(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/gi)].map((match) =>
    match[0].toLowerCase().replace(/\s+/g, ""),
  );
  const fonts = [...String(css || "").matchAll(/font-family\s*:\s*([^;}]+)/gi)].map((match) =>
    match[1].replace(/["']/g, "").toLowerCase().replace(/\s+/g, " ").trim(),
  );
  const palette = [...new Set(colours)].sort().join(",");
  const type = [...new Set(fonts)].sort().join(",");
  return palette || type ? sha256Hex(`${palette}|${type}`) : "";
}

/**
 * The brief, reduced to the words that carry it. Re-asking for the same page in
 * a new account reuses most of them, so this matches before a page is even
 * generated — it is the only signal available ahead of the model call.
 */
export async function promptSignature(text) {
  const words = String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 2);
  if (words.length < 4) return "";
  return sha256Hex([...new Set(words)].sort().join(" "));
}

/** Other accounts that already produced or asked for this same thing. */
export async function linkedAccounts(db, userId, signatures) {
  const clauses = [];
  const binds = [];
  if (signatures.promptSig) {
    clauses.push("prompt_sig = ?");
    binds.push(signatures.promptSig);
  }
  if (signatures.styleSig) {
    clauses.push("style_sig = ?");
    binds.push(signatures.styleSig);
  }
  if (signatures.paletteSig) {
    clauses.push("palette_sig = ?");
    binds.push(signatures.paletteSig);
  }
  if (!clauses.length) return [];
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const { results } = await db
    .prepare(
      `SELECT DISTINCT user_id FROM generation_signals WHERE created_at >= ? AND user_id IS NOT NULL AND (${clauses.join(" OR ")}) LIMIT 50`,
    )
    .bind(since, ...binds)
    .all();
  return (results || []).map((row) => row.user_id).filter((id) => id && id !== userId);
}

/**
 * Pages used this month by an account and everyone linked to it. Signing up
 * again does not buy a fresh allowance when the pages are the same.
 */
export async function accountPages(db, userId, signatures) {
  const linked = await linkedAccounts(db, userId, signatures);
  const ids = [userId, ...linked].slice(0, 50);
  const month = nowIso().slice(0, 7);
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM ai_events WHERE month = ? AND ok = 1 AND user_id IN (${ids.map(() => "?").join(",")})`,
    )
    .bind(month, ...ids)
    .first();
  return { pages: Number(row?.n || 0), linked: linked.length };
}

/** One row per generation. Never throws: a signature cannot break a page. */
export async function recordSignals(env, signal) {
  const db = env && env.DB;
  if (!db) return;
  const at = nowIso();
  try {
    await db
      .prepare(
        "INSERT INTO generation_signals (id, created_at, day, month, user_id, tier, ip_hash, subnet, asn, country, device_hash, proxy, prompt_sig, style_sig, palette_sig, template_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        crypto.randomUUID(),
        at,
        at.slice(0, 10),
        at.slice(0, 7),
        signal.userId || null,
        signal.tier || "free",
        signal.ipHash || null,
        signal.subnet || null,
        signal.asn || null,
        signal.country || null,
        signal.device || null,
        signal.proxy ? 1 : 0,
        signal.promptSig || null,
        signal.styleSig || null,
        signal.paletteSig || null,
        signal.templateId || null,
      )
      .run();
  } catch (err) {
    console.error("abuse: could not record the signature:", err && err.message ? err.message : err);
  }
}

/** Admin view: shared designs, hosting networks and repeated briefs. */
export async function linkReport(db, days) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const designs = await db
    .prepare(
      "SELECT style_sig, COUNT(DISTINCT user_id) AS accounts, COUNT(*) AS pages FROM generation_signals WHERE day >= ? AND user_id IS NOT NULL AND style_sig IS NOT NULL GROUP BY style_sig HAVING COUNT(DISTINCT user_id) > 1 ORDER BY accounts DESC LIMIT 20",
    )
    .bind(since)
    .all();
  const hosting = await db
    .prepare(
      "SELECT subnet, COUNT(*) AS pages, COUNT(DISTINCT COALESCE(user_id, ip_hash)) AS sources FROM generation_signals WHERE day >= ? AND proxy = 1 GROUP BY subnet ORDER BY pages DESC LIMIT 20",
    )
    .bind(since)
    .all();
  const briefs = await db
    .prepare(
      "SELECT prompt_sig, COUNT(DISTINCT COALESCE(user_id, ip_hash)) AS sources FROM generation_signals WHERE day >= ? AND prompt_sig IS NOT NULL GROUP BY prompt_sig HAVING COUNT(DISTINCT COALESCE(user_id, ip_hash)) > 1 ORDER BY sources DESC LIMIT 20",
    )
    .bind(since)
    .all();
  const trim = (rows) =>
    (rows || []).map((row) => ({
      ...row,
      style_sig: row.style_sig ? `${row.style_sig.slice(0, 12)}…` : row.style_sig,
      prompt_sig: row.prompt_sig ? `${row.prompt_sig.slice(0, 12)}…` : row.prompt_sig,
    }));
  return {
    since,
    shared_designs: trim(designs.results),
    hosting_networks: hosting.results || [],
    repeated_briefs: trim(briefs.results),
  };
}
