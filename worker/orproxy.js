// Inference reaches OpenRouter through the ORPROXY service binding when the
// account has one: a single Worker (orproxy -> ai-proxy) holds the key, the model
// allowlist and the spend ledger, so this app needs no key of its own and cannot
// outspend its share of the account.
//
// The proxy does not speak OpenRouter's API. It is one entry point:
//
//   POST /api/chat { messages|message, model, max_tokens, temperature, provider }
//     -> { text, route, model, context }
//
// so this file is the adapter, and the direct OpenRouter call each caller already
// had stays as the fallback: a service binding resolves only inside the account
// and only after a deploy, which means local `wrangler dev` and any account
// without the proxy keep working off OPENROUTER_API_KEY.
//
// Two things the proxy does not carry back, both handled by the callers: usage
// (so a proxied call records no tokens and no cost) and response_format (so JSON
// is asked for in the prompt — worker/ai.js already does, and its repair pass
// covers a miss).
export const OPENROUTER_ORIGIN = "https://openrouter.ai";

// orproxy rewrites the host to ai-proxy and forwards the path untouched, so only
// the path matters here. /api/chat is the endpoint that takes OpenRouter messages.
const PROXY_ENDPOINT = "https://ai-proxy/api/chat";

export function hasProxy(env) {
  return !!(env && env.ORPROXY && typeof env.ORPROXY.fetch === "function");
}

/**
 * One chat through the proxy, in the shape the callers already expect:
 * { text, usage }. usage is always null — the proxy does not return it.
 */
export async function proxyChat(env, { model, messages, maxTokens, temperature, timeoutMs }) {
  const remaining = Math.max(5_000, Number(timeoutMs) || 60_000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remaining);
  let res;
  try {
    res = await env.ORPROXY.fetch(PROXY_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model,
        messages,
        // Without this the proxy is free to answer from Workers AI instead of the
        // OpenRouter model that was asked for.
        provider: "openrouter",
        ...(Number(maxTokens) > 0 ? { max_tokens: Number(maxTokens) } : {}),
        ...(temperature === undefined || temperature === null ? {} : { temperature }),
      }),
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
    const detail =
      data &&
      (data.message ||
        (data.error && data.error.message) ||
        (typeof data.error === "string" ? data.error : ""));
    throw new Error(detail || `The inference proxy answered ${res.status}.`);
  }
  const text = data && typeof data.text === "string" ? data.text : "";
  if (!text) throw new Error("The model returned nothing.");
  return { text, usage: null };
}
