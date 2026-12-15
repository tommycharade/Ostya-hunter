import { Database, Network, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { useRef } from "react";

import { ColumnResults } from "@/app/(prowler)/data-discovery/_components/column-results";
import { Button } from "@/components/shadcn";
import {
  diagramLink,
  type WorkloadNode,
  type WorkloadView,
} from "@/lib/architecture/workload-map";

export function stamp(value: string) {
  return new Date(value).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

export function ResourceInspector({
  node,
  view,
  select,
  mode,
  edit,
}: {
  node: WorkloadNode;
  view: WorkloadView;
  select: (key: string) => void;
  mode: string;
  edit: (action: string) => void;
}) {
  const lastShown = useRef("");
  const inspections = node.inspections;
  const links = view.edges.filter(
    (e) => e.source === node.key || e.target === node.key,
  );
  const nodes = new Map(view.nodes.map((n) => [n.key, n]));
  const open = node.findings.filter((f) => !f.muted);
  return (
    <aside
      aria-label="Resource details"
      tabIndex={-1}
      ref={(el) => {
        if (!el || lastShown.current === node.key) return;
        lastShown.current = node.key;
        el.scrollTop = 0;
        if (window.matchMedia("(max-width: 1023px)").matches) {
          el.scrollIntoView({ block: "nearest" });
        }
      }}
      className="bg-bg-neutral-primary border-border-neutral-secondary divide-border-neutral-secondary min-w-0 divide-y rounded-xl border text-sm break-words lg:max-h-[606px] lg:overflow-y-auto"
    >
      <div className="grid gap-2 p-4">
        <div className="text-text-neutral-secondary flex flex-wrap items-center gap-1 text-xs">
          {node.service.toUpperCase()} · {node.region || node.kind} ·{" "}
          <span className="capitalize">{node.membership}</span>
        </div>
        <h3 className="text-base font-semibold break-all">{node.name}</h3>
        <p className="text-text-neutral-secondary text-xs">
          {node.service === "supabase"
            ? "Project"
            : node.service === "vercel"
              ? "Team"
              : "AWS"}{" "}
          {node.account} · {stamp(node.at)}
        </p>
        {node.network?.vpc && (
          <div className="text-text-neutral-secondary grid gap-1 text-xs">
            <p>VPC · {node.network.vpc}</p>
            {node.network.zone && <p>Zone · {node.network.zone}</p>}
            {node.network.subnets?.map((s) => (
              <p key={s.name}>
                Subnet · {s.name}
                {s.zone && " · " + s.zone}
              </p>
            ))}
          </div>
        )}
        {node.uncertain && (
          <p className="text-text-warning-primary">
            Unable to verify in the latest scan.
          </p>
        )}
        {node.review && (
          <p className="text-text-warning-primary">
            {node.review}. Review the earlier assignment.
          </p>
        )}
        {view.editable &&
          node.service !== "supabase" &&
          (node.membership === "suggested" || node.review) && (
            <div className="flex gap-2">
              <Button size="sm" onClick={() => edit("confirm")}>
                Confirm
              </Button>
              {node.membership === "suggested" && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => edit("dismiss")}
                >
                  Dismiss
                </Button>
              )}
            </div>
          )}
        <div className="flex flex-wrap gap-3 text-xs">
          {node.scan && (
            <Link
              href={"/scans/" + node.scan + "/architecture"}
              className="text-button-primary underline"
            >
              Scan evidence
            </Link>
          )}
          {node.resource && (
            <Link
              className="text-button-primary underline"
              href={"/resources?resourceId=" + node.resource}
            >
              Inventory
            </Link>
          )}
        </div>
      </div>
      {mode !== "Data" && (
        <section className="grid gap-3 p-4">
          <h4 className="flex items-center gap-2 font-semibold">
            <ShieldAlert aria-hidden="true" className="size-4" />
            Security · {open.length} open
          </h4>
          {node.securityGap ? (
            <p>
              {node.assessed
                ? "Checks incomplete. Showing previous verified results."
                : "Checks unavailable for this resource."}
            </p>
          ) : (
            !node.findings.length && <p>No failures in verified checks.</p>
          )}
          {node.findings.map((f) => (
            <div key={f.id} className="grid gap-1">
              <span className="text-text-error-primary text-xs font-semibold uppercase">
                {f.muted ? "Muted · " : ""}
                {f.severity}
              </span>
              <Link
                className="break-words underline underline-offset-2"
                href={"/findings/" + f.id}
              >
                {f.title}
              </Link>
              <p className="text-text-neutral-secondary text-xs">
                {stamp(f.at)}
              </p>
            </div>
          ))}
          {node.assessed && (
            <p className="text-text-neutral-secondary text-xs">
              Last checked {stamp(node.assessed)}
            </p>
          )}
        </section>
      )}
      {view.discoveryRead && mode !== "Security" && node.data && (
        <section className="grid gap-3 p-4">
          <h4 className="flex items-center gap-2 font-semibold">
            <Database aria-hidden="true" className="size-4" />
            Data Discovery
          </h4>
          {!inspections.length && (
            <p>
              {["s3", "logs", "cloudwatch", "supabase"].includes(node.service)
                ? "Not scanned. Contents are unknown."
                : "Inspection unsupported. Contents are unknown."}
            </p>
          )}
          {inspections.map((r) => (
            <div className="grid gap-1" key={r.run}>
              {!r.columns && (
                <span className="text-text-neutral-secondary text-xs">
                  {r.label} · {r.selection}
                  {r.hours ? " · " + r.hours + " hours" : ""}
                </span>
              )}
              {r.windowStart && r.windowEnd ? (
                <p className="text-text-neutral-secondary text-xs">
                  Events from {stamp(new Date(r.windowStart).toISOString())} to{" "}
                  {stamp(new Date(r.windowEnd).toISOString())} (exclusive)
                </p>
              ) : null}
              {r.columns ? (
                <ColumnResults columns={r.columns} />
              ) : (
                <strong className="capitalize">
                  {r.categories.length
                    ? r.categories.join(", ").replaceAll("_", " ").toLowerCase()
                    : r.state !== "COMPLETED" ||
                        r.coverage === "NONE" ||
                        r.coverage === "UNKNOWN"
                      ? "No verified coverage"
                      : "No matches in inspected content"}
                </strong>
              )}
              <p className="text-text-neutral-secondary text-xs">
                {r.coverage.toLowerCase()} · {r.selected}{" "}
                {r.columns ? "rows" : "selected"} · {stamp(r.at)}
              </p>
              {(r.previous ||
                r.stale ||
                r.state !== "COMPLETED" ||
                r.coverage === "PARTIAL") && (
                <p className="text-text-warning-primary text-xs">
                  {r.previous ? "Previous result · " : ""}
                  {r.stale ? "Stale · " : ""}
                  {r.state.toLowerCase()} · verify coverage
                </p>
              )}
              {r.rule && <p className="text-xs">Policy · {r.rule}</p>}
            </div>
          ))}
          {(node.resource || node.discoveryAsset) && (
            <Link
              className="text-button-primary text-xs underline"
              href={
                "/data-discovery?asset=" +
                (node.discoveryAsset ?? node.resource) +
                (node.discoverySource ? "&source=" + node.discoverySource : "")
              }
            >
              View discovery results
            </Link>
          )}
        </section>
      )}
      {links.length > 0 && (
        <section className="grid gap-2 p-4">
          <h4 className="flex items-center gap-2 font-semibold">
            <Network className="size-4" />
            Connections
          </h4>
          {links.map((edge, i) => {
            const target = nodes.get(
              edge.source === node.key ? edge.target : edge.source,
            );
            return (
              target && (
                <div key={i} className="min-w-0">
                  <Button
                    type="button"
                    variant="link"
                    size="link-sm"
                    onClick={() => select(target.key)}
                  >
                    <span className="text-left break-all whitespace-normal">
                      {edge.source === node.key ? "To " : "From "}
                      {target.name}
                    </span>
                  </Button>
                  <span className="text-text-neutral-secondary block text-xs">
                    {edge.kind} · {edge.label}
                  </span>
                </div>
              )
            );
          })}
        </section>
      )}
      {node.other.length > 0 && (
        <section className="grid gap-2 p-4">
          <h4 className="font-semibold">Other workloads</h4>
          {node.other.map((o) => (
            <Link
              className="text-button-primary text-xs underline"
              href={diagramLink(o.app, o.key, node.key, view.at ?? undefined)}
              key={o.key}
            >
              {o.name} · {o.title} · {o.status}
            </Link>
          ))}
        </section>
      )}
    </aside>
  );
}
