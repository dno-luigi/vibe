// Where people actually pay. The QR is drawn in the browser from a cash.app
// link, so nothing about a buyer leaves this site to render it.
import { useEffect, useMemo, useState } from "react";
import qrcode from "qrcode-generator";

const money = (cents) => `$${(Number(cents || 0) / 100).toFixed(2)}`;

/** https://cash.app/$tag/12.00 opens Cash App with the amount already filled in. */
function cashLink(handle, cents) {
  const tag = String(handle || "").trim().replace(/^\$+/, "");
  if (!tag) return "";
  return `https://cash.app/$${tag}/${(Number(cents || 0) / 100).toFixed(2)}`;
}

/** The QR module grid as one SVG path; no canvas, no image request. */
function qrMatrix(text) {
  if (!text) return null;
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const cells = [];
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (qr.isDark(row, col)) cells.push(`M${col} ${row}h1v1h-1z`);
    }
  }
  return { count, d: cells.join("") };
}

export default function PayPanel({ open, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [plan, setPlan] = useState("");
  const [copied, setCopied] = useState("");

  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    setError("");
    fetch("/api/billing/methods", { headers: { accept: "application/json" } })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!alive) return;
        if (!res.ok) {
          setError(body.error || "Payments are not set up yet.");
          return;
        }
        setData(body);
        setPlan((current) => current || body.prices?.[0]?.plan || "");
      })
      .catch(() => {
        if (alive) setError("Could not reach the server. Try again in a moment.");
      });
    return () => {
      alive = false;
    };
  }, [open]);

  // Escape closes it, and the page behind it stops scrolling while it is open.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  const price = data?.prices?.find((entry) => entry.plan === plan) || data?.prices?.[0];
  const cashapp = data?.methods?.find((entry) => entry.id === "cashapp");
  const chime = data?.methods?.find((entry) => entry.id === "chime");
  const link = price && cashapp ? cashLink(cashapp.handle, price.price_cents) : "";
  const matrix = useMemo(() => qrMatrix(link), [link]);

  async function copy(text, which) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(which);
      setTimeout(() => setCopied(""), 1600);
    } catch {
      setNotice(`Copy this by hand: ${text}`);
    }
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center sm:items-center sm:p-6">
      <button
        type="button"
        aria-label="Close payment details"
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-black/70 backdrop-blur-sm"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pay-title"
        className="relative max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-theme border border-line bg-surface p-6 shadow-2xl sm:rounded-theme sm:p-7"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="pay-title" className="text-[22px] font-[650] text-ink">
              Pay with Cash App or Chime
            </h2>
            <p className="mt-1 text-[15px] leading-[1.55] text-muted">
              Scan the code or send to the handle below. Your plan starts the day the payment is confirmed.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-theme border border-line px-2.5 py-1 text-[14px] text-muted transition-colors hover:border-[#3A4552] hover:text-ink"
          >
            Close
          </button>
        </div>

        {error ? (
          <p className="mt-6 rounded-theme border border-line bg-[#0E1115] p-4 text-[15px] leading-[1.55] text-ink">{error}</p>
        ) : !data ? (
          <p className="mt-6 text-[15px] text-muted">Loading the price…</p>
        ) : !data.prices.length ? (
          <p className="mt-6 rounded-theme border border-line bg-[#0E1115] p-4 text-[15px] leading-[1.55] text-ink">
            Paid plans are paused while this page is being finished. Nothing is for sale right now, and nothing will be
            charged.
          </p>
        ) : (
          <>
            {data.prices.length > 1 && (
              <div className="mt-5 flex flex-wrap gap-2">
                {data.prices.map((entry) => (
                  <button
                    key={entry.plan}
                    type="button"
                    onClick={() => setPlan(entry.plan)}
                    aria-pressed={entry.plan === plan}
                    className={`rounded-theme border px-3 py-1.5 text-[14px] capitalize transition-colors ${
                      entry.plan === plan
                        ? "border-primary bg-primary/10 text-ink"
                        : "border-line text-muted hover:border-[#3A4552] hover:text-ink"
                    }`}
                  >
                    {entry.plan} · {money(entry.price_cents)}
                  </button>
                ))}
              </div>
            )}

            {price && (
              <p className="mt-5 text-[15px] text-muted">
                <span className="text-[26px] font-[650] text-ink">{money(price.price_cents)}</span> for{" "}
                {price.period_months === 1 ? "one month" : `${price.period_months} months`} of {price.plan}
              </p>
            )}

            {cashapp && link && matrix && (
              <div className="mt-5 flex flex-col items-center gap-3 rounded-theme border border-line bg-[#0E1115] p-5 sm:flex-row sm:items-center sm:gap-5">
                <div className="rounded-[10px] bg-white p-3">
                  <svg
                    role="img"
                    aria-label={`Cash App code for ${money(price.price_cents)} to ${cashapp.handle}`}
                    width="164"
                    height="164"
                    viewBox={`-4 -4 ${matrix.count + 8} ${matrix.count + 8}`}
                    shapeRendering="crispEdges"
                  >
                    {/* The 4-module quiet zone is part of the SVG, not the padding around it,
                        so the code stays scannable however the panel is styled. */}
                    <rect x="-4" y="-4" width={matrix.count + 8} height={matrix.count + 8} fill="#ffffff" />
                    <path d={matrix.d} fill="#0B0D10" />
                  </svg>
                </div>
                <div className="min-w-0 text-center sm:text-left">
                  <p className="text-[15px] font-[600] text-ink">Scan in the Cash App camera</p>
                  <p className="mt-1 break-all text-[14px] text-muted">{link}</p>
                  <button
                    type="button"
                    onClick={() => copy(link, "link")}
                    className="mt-2 rounded-theme border border-line px-3 py-1.5 text-[14px] text-ink transition-colors hover:border-[#3A4552]"
                  >
                    {copied === "link" ? "Copied" : "Copy link"}
                  </button>
                </div>
              </div>
            )}

            {chime && (
              <div className="mt-4 rounded-theme border border-line p-4">
                <p className="text-[14px] uppercase tracking-[0.08em] text-muted">Chime</p>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[16px] text-ink">{chime.handle}</span>
                  <button
                    type="button"
                    onClick={() => copy(chime.handle, "chime")}
                    className="rounded-theme border border-line px-2 py-1 text-[13px] text-muted transition-colors hover:border-[#3A4552] hover:text-ink"
                  >
                    {copied === "chime" ? "Copied" : "Copy"}
                  </button>
                </div>
                <p className="mt-1 text-[14px] leading-[1.55] text-muted">
                  Send {price ? money(price.price_cents) : "the amount"} and put your account email in the note.
                </p>
              </div>
            )}

            <p className="mt-5 text-[14px] leading-[1.6] text-muted">
              Nothing is charged automatically and no card details are asked for. Put your email in the note so the payment
              can be matched to your account.
            </p>
            {notice && <p className="mt-3 text-[14px] text-ink">{notice}</p>}
          </>
        )}
      </div>
    </div>
  );
}
