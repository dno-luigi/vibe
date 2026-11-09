// The visual check, and nothing more than that: take a picture of the page, ask a
// vision model what looks wrong, hand the answer back so the builder can fix it.
//
// Where the picture comes from: the visitor's own browser when it can draw one
// (free, instant), otherwise Cloudflare's browser rendering in worker/shot.js —
// every browser on iOS needs that second path.
//
// Two models, tried in order, first usable answer wins. gemma-3-12b-it finds real
// problems (it caught a duplicated heading the 4B missed); the 4B is the fast
// backstop at the same input price.
import { costOf, recordEvent, resolveIdentity } from "./gateway.js";
import { OPENROUTER_ORIGIN, hasProxy, proxyChat } from "./orproxy.js";
import { screenshotProject } from "./shot.js";
import { fail, json } from "./util.js";

const MODELS = ["google/gemma-3-12b-it", "google/gemma-3-4b-it"];
const IMAGE_URL = /^data:image\/(png|jpeg);base64,/;
const MAX_IMAGE = 3_500_000; // characters of base64, roughly a 2.5 MB picture

function promptFor(brief, instruction) {
  return [
    "You are looking at a screenshot of a small web page that was just built.",
    brief ? `The page was asked to be: ${brief}` : "",
    instruction ? `The change just requested was: ${instruction}` : "",
    "Say only what you can see in the picture.",
    'Reply with JSON only: {"verdict":"ok"|"issues","issues":[{"where":"header|hero|nav|body|footer","problem":"what looks wrong","fix":"the CSS or text change that fixes it"}]}',
    "Empty issues array when the page looks right. No prose, no code fences.",
    "A page with nothing visibly wrong gets verdict ok.",
  ].filter(Boolean).join("\n");
}

function parseReview(reply) {
  const raw = String(reply || "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The vision model did not send JSON.");
  let obj;
  try { obj = JSON.parse(raw.slice(start, end + 1)); } catch { throw new Error("The vision model did not send JSON."); }
  const issues = (Array.isArray(obj.issues) ? obj.issues : [])
    .map((i) => ({
      where: String((i && i.where) || "").slice(0, 40),
      problem: String((i && i.problem) || "").slice(0, 300),
      fix: String((i && i.fix) || "").slice(0, 300),
    }))
    .filter((i) => i.problem && i.fix)
    .slice(0, 8);
  return { verdict: issues.length ? "issues" : "ok", issues };
}

/** The direct call, used when the account has no ORPROXY binding. */
async function reviewDirect(env, { model, messages, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${OPENROUTER_ORIGIN}/api/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${env.OPENROUTER_API_KEY}` },
      body: JSON.stringify({
        model,
        max_tokens: 1200,
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages,
      }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data && data.error && data.error.message) || `The vision provider answered ${res.status}.`);
    const message = (data.choices && data.choices[0] && data.choices[0].message) || {};
    return { text: message.content || message.reasoning || "", usage: data.usage || null };
  } finally {
    clearTimeout(timer);
  }
}

export async function handleVision(request, env, body) {
  if (!env.OPENROUTER_API_KEY && !hasProxy(env)) {
    return fail(503, "ai_not_configured", "Visual checks need the ORPROXY proxy or an OPENROUTER_API_KEY secret.");
  }

  const identity = env.DB ? await resolveIdentity(request, env.DB) : { tier: "free", userId: null };
  if (!identity.userId) return fail(401, "sign_in_required", "Sign in to run a visual check on a page.");

  // 1. The picture.
  let image = String(body.image || "");
  let capture = "client";
  if (body.capture === "browser" || !IMAGE_URL.test(image)) {
    const project = body.project && typeof body.project === "object" ? body.project : null;
    if (!project) return fail(400, "invalid_image", "Send a PNG or JPEG data URL, or send the project so it can be screenshotted.");
    const started = Date.now();
    try {
      const shot = await screenshotProject(env, project);
      image = shot.dataUrl;
      capture = "browser";
      await recordEvent(env, { tier: identity.tier, userId: identity.userId, provider: "browser-run", model: "screenshot", ms: Date.now() - started, ok: true });
    } catch (err) {
      await recordEvent(env, { tier: identity.tier, userId: identity.userId, provider: "browser-run", model: "screenshot", ms: Date.now() - started, ok: false, error: err && err.message });
      return fail(502, "capture_failed", (err && err.message) || "The page could not be screenshotted. Your page is unchanged.");
    }
  }
  if (!IMAGE_URL.test(image)) return fail(400, "invalid_image", "Send a PNG or JPEG data URL.");
  if (image.length > MAX_IMAGE) return fail(413, "too_large", "That screenshot is too large to check.");

  // 2. The look.
  const text = promptFor(String(body.brief || "").slice(0, 2000), String(body.instruction || "").slice(0, 2000));
  const messages = [{
    role: "user",
    content: [{ type: "text", text }, { type: "image_url", image_url: { url: image } }],
  }];
  const timeoutMs = Number(env.AI_TIMEOUT_MS || 45000) || 45000;
  let lastError;

  for (const model of MODELS) {
    const started = Date.now();
    try {
      // Same door as generation: the proxy when it is bound, the key when it is
      // not. Both return { text, usage } so the check below reads one shape.
      const out = hasProxy(env)
        ? await proxyChat(env, { model, messages, maxTokens: 1200, temperature: 0.2, timeoutMs })
        : await reviewDirect(env, { model, messages, timeoutMs });
      const parsed = parseReview(out.text);

      await recordEvent(env, {
        tier: identity.tier, userId: identity.userId, provider: "openrouter-vision", model,
        ms: Date.now() - started, usage: out.usage || null,
        cost: costOf(model, out.usage || null), ok: true,
      });
      return json({ verdict: parsed.verdict, issues: parsed.issues, model, capture });
    } catch (err) {
      lastError = err;
      await recordEvent(env, {
        tier: identity.tier, userId: identity.userId, provider: "openrouter-vision", model,
        ms: Date.now() - started, ok: false, error: String((err && err.message) || "").slice(0, 300),
      });
    }
  }

  console.error("vision: no model answered:", lastError && lastError.message);
  return fail(502, "vision_failed", "The page could not be checked right now. Your page is unchanged.");
}
