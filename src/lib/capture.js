import { buildDocument } from "./build";

/*
  A screenshot of the built page, taken in the visitor's own browser.
  The document renders in a same-origin iframe (generated pages are already
  script-free: build.js strips scripts and on* handlers), is serialized into an
  SVG foreignObject, and painted onto a canvas. No browser service, no cost.
  Throws when this browser cannot draw a foreignObject (some iOS builds): the
  caller treats that as "check unavailable", never as a failed generation.
*/
export async function captureDocument(project, { width = 1100, maxHeight = 1800, quality = 0.82 } = {}) {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;left:-20000px;top:0;width:" + width + "px;height:900px;border:0;";
  await new Promise((resolve, reject) => {
    frame.onload = resolve;
    frame.onerror = () => reject(new Error("The page could not be rendered for a check."));
    frame.srcdoc = buildDocument(project);
    document.body.appendChild(frame);
  });

  try {
    const doc = frame.contentDocument;
    if (!doc || !doc.documentElement) throw new Error("The page could not be rendered for a check.");
    // Let layout and font fallbacks settle before serializing.
    await new Promise((r) => setTimeout(r, 250));
    const height = Math.min(maxHeight, Math.max(640, doc.documentElement.scrollHeight || 900));
    const serialized = new XMLSerializer().serializeToString(doc.documentElement);
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '">' +
      '<foreignObject x="0" y="0" width="100%" height="100%">' + serialized + "</foreignObject></svg>";

    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error("This browser cannot draw the page to an image."));
      image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    });

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This browser cannot draw the page to an image.");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(image, 0, 0, width, height);
    return canvas.toDataURL("image/jpeg", quality);
  } finally {
    frame.remove();
  }
}
