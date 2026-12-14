import Link from "next/link";

import type { Timeline } from "../_types/operations";

import { IssueControls } from "./issue-controls";

export function DetectionTimeline({
  data,
  id,
  realtime = false,
  from = 1,
}: {
  data: Timeline;
  id: string;
  realtime?: boolean;
  from?: number;
}) {
  const origin = from > 1 ? String(from) : "";
  return (
    <section
      aria-label="Detection history"
      className="flex min-w-0 flex-col gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Detection history</h1>
        <Link
          className="text-text-primary text-sm underline"
          href={
            realtime
              ? `/alerts/inbox/${id}${origin ? "?from=" + origin : ""}`
              : `/realtime?notice=${id}${origin ? "&from=" + origin : ""}`
          }
        >
          {realtime ? "View original alert" : "View in Realtime"}
        </Link>
      </div>
      {data.state === "expired" && (
        <p role="status">
          Some evidence has expired or is no longer available.
        </p>
      )}
      {!data.issues.length && (
        <p>No observations are available for this alert.</p>
      )}
      {data.issues.map((issue) => (
        <article
          key={issue.id}
          className="bg-bg-neutral-secondary border-border-neutral-secondary flex min-w-0 flex-col gap-4 rounded-xl border p-4 sm:p-6"
        >
          <header className="flex flex-col gap-1">
            <div className="text-text-neutral-secondary flex flex-wrap items-center gap-2 text-sm">
              <span>{issue.region}</span>
              <span>· Stream {issue.health.toLowerCase()}</span>
              <span>· Monitor only</span>
            </div>
            <h2 className="text-lg font-semibold wrap-anywhere">
              {issue.target}
            </h2>
            <p className="text-text-neutral-secondary text-sm wrap-anywhere">
              {issue.control} · v{issue.version}
            </p>
            <p className="text-sm font-medium">
              {issue.opened ? "Open" : "Resolved"} · Occurrence{" "}
              {issue.occurrence}
              {issue.muted ? " · Muted" : ""}
              {issue.recheck ? " · Recheck pending" : ""}
              {issue.assigned ? " · Assigned" : ""}
              {issue.acknowledged ? " · Acknowledged" : ""}
            </p>
          </header>
          {issue.can_manage && issue.opened && (
            <IssueControls notice={id} issue={issue} />
          )}
          <ol className="divide-border-neutral-secondary divide-y">
            {issue.events.map((item) => (
              <li
                key={item.id}
                className="flex flex-col gap-1 py-3 text-sm wrap-anywhere"
              >
                <div className="flex flex-wrap items-center gap-2 font-medium">
                  <span>{item.source === "scan" ? "Scan" : "Realtime"}</span>
                  <span
                    className={
                      item.status === "FAIL"
                        ? "text-text-error-primary"
                        : "text-text-neutral-primary"
                    }
                  >
                    {item.status}
                  </span>
                  <span>· {item.decision.replaceAll("_", " ")}</span>
                  {item.matched && (
                    <span className="text-text-primary">
                      Matched this alert
                    </span>
                  )}
                </div>
                <time dateTime={item.observed}>
                  Observed {new Date(item.observed).toUTCString()}
                </time>
                <span className="text-text-neutral-secondary">
                  Received {new Date(item.arrived).toUTCString()}
                </span>
                {item.operation && (
                  <p>
                    {item.operation} · Event {item.event}
                  </p>
                )}
                {item.expired ? (
                  <p>Original evidence expired or unavailable.</p>
                ) : (
                  item.finding && (
                    <p>
                      Scan {item.scan} ·{" "}
                      <Link
                        className="text-text-primary underline"
                        href={`/findings/${item.finding}`}
                      >
                        Finding {item.finding}
                      </Link>
                    </p>
                  )
                )}
                {item.handoff && (
                  <span className="text-text-neutral-secondary">
                    Delivery decision · {item.handoff.replaceAll("_", " ")}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </article>
      ))}
    </section>
  );
}
