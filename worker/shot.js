// A screenshot of the built page, taken by Cloudflare's Browser Run service.
//
// The visitor's own browser takes the first one (src/lib/capture.js): it is free
// and instant. This is the fallback for the browsers that cannot draw a
// foreignObject — every browser on iOS, whatever its icon says — and the way to
// put several models in front of exactly the same pixels.
import { buildDocument } from "../src/lib/build.js";

// A landing page is short; 1800px of it is enough for a model to judge layout.
// fullPage on a broken layout can mean a 40,000px image no model will accept.
const HEIGHT = 1800;

export function browserScreenshotsEnabled(env) {
  return !!env.BROWSER;
}

/** { dataUrl, browserMs } for a project, rendered by Browser Run. Throws with a readable reason. */
export async function screenshotProject(env, project, { width = 1100, quality = 82 } = {}) {
  if (!env.BROWSER) throw new Error("Screenshots by the browser service are not enabled for this site.");

  // quickAction takes plain JSON only: an AbortSignal in the options fails with
  // "AbortSignal serialization is not enabled". The service has its own timeout.
  const res = await env.BROWSER.quickAction("screenshot", {
    html: buildDocument(project || {}),
    viewport: { width, height: HEIGHT },
    screenshotOptions: { type: "jpeg", quality, fullPage: false },
  });

  if (!res || !res.ok) throw new Error(`The browser service could not screenshot the page (${res ? res.status : "no response"}).`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!bytes.length) throw new Error("The browser service returned an empty screenshot.");

  return { dataUrl: `data:image/jpeg;base64,${toBase64(bytes)}`, browserMs: Number(res.headers.get("x-browser-ms-used") || 0) || null };
}

// btoa wants a binary string; spreading one byte at a time blows the stack on images.
function toBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return btoa(binary);
}
