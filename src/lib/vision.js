import { cloudCall } from "../wron-kit/cloud";
import { captureDocument } from "./capture";

/*
  Look at the page the way a person does, then name what is wrong.
  Returns { verdict: "ok" | "issues" | "unavailable", issues, model?, capture?, note? }.

  The screenshot is taken here when this browser can draw one (free, instant); when
  it cannot, the project goes to the Worker instead and Browser Run screenshots it.
  Either way the reply is a check, never a failed generation.
*/
export async function checkPage(project, { brief, instruction } = {}) {
  let image = "";
  let note = "";
  try {
    image = await captureDocument(project);
  } catch (err) {
    note = (err && err.message) || "This browser could not draw the page.";
  }

  try {
    const out = image
      ? await cloudCall("vision", { image, brief, instruction })
      : await cloudCall("vision", { project, capture: "browser", brief, instruction });
    return { verdict: out.verdict, issues: out.issues || [], model: out.model, capture: out.capture || (image ? "client" : "browser"), note };
  } catch (err) {
    // Both ways failed, or this page is not signed in: say so plainly, keep the page.
    return { verdict: "unavailable", issues: [], note: note || (err && err.message) || "The page could not be checked." };
  }
}
