import { cn } from "@wron/kit";

/*
  Shown while a page is being generated. It reports what is actually true — that
  the request is still running and how long it has been — rather than inventing a
  percentage of work the browser cannot see.
*/
export default function BuildingNote({ seconds = 0, compact = false }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn("rounded-theme border border-line bg-[#0E1115] p-3", compact ? "" : "mt-3")}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-[14px] font-[650] text-ink">
          <span className="h-2 w-2 animate-pulse rounded-full bg-accent" aria-hidden="true" />
          {seconds > 45 ? "Still building — this one is slow" : "Building your page"}
        </span>
        <span className="tabular-nums text-[13px] text-muted" aria-hidden="true">{seconds}s</span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line" aria-hidden="true">
        <div className="h-full w-full animate-pulse rounded-full bg-accent/80" />
      </div>
      <p className="mt-2 text-[13px] text-muted">
        Most pages take 10–60 seconds. Keep this tab open — your prompt is safe.
      </p>
    </div>
  );
}
