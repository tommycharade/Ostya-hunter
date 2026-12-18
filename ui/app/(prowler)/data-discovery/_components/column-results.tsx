import { Database } from "lucide-react";

import { Badge, Card, CardHeader, CardContent } from "@/components/shadcn";
import type { DiscoveryColumns } from "@/lib/architecture/discovery-columns";

import { entity, readable } from "../_lib/assessment";
import type { Source } from "../_lib/schema";

export function ColumnResults({
  columns,
  table,
  labels,
}: {
  columns: DiscoveryColumns;
  table?: string;
  labels?: Record<string, string>;
}) {
  return (
    <div className="divide-border-neutral-secondary flex min-w-0 flex-col divide-y">
      {Object.entries(columns).map(([name, details]) => (
        <div
          key={name}
          className={
            table
              ? "grid min-w-0 items-center gap-2 py-3 sm:grid-cols-[1.2fr_0.75fr_1.55fr]"
              : "grid min-w-0 gap-2 py-2"
          }
        >
          <strong className="text-sm [overflow-wrap:anywhere]">
            {table ? table + "." + name : name}
          </strong>
          <div className="grid gap-1">
            <span className="text-sm font-semibold tabular-nums">
              {details.matched} of {details.inspected}
            </span>
            <span className="text-text-neutral-tertiary text-xs">
              Rows with matches
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(details.matches)
              .sort()
              .map(([kind, count]) => (
                <Badge key={kind} variant="tag">
                  {entity(kind, labels)} · {count}
                </Badge>
              ))}
            {!details.matched && (
              <span className="text-text-neutral-secondary text-xs">
                {details.inspected
                  ? "No matches in inspected values"
                  : "No values inspected"}
              </span>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

export function SupabaseOverview({ rows }: { rows: Source[] }) {
  const tables = rows.filter((row) => row.attributes.scope.kind === "supabase");
  if (!tables.length) return null;
  return (
    <Card variant="base" className="min-w-0 gap-2">
      <CardHeader>
        <h2 className="flex items-center gap-2 font-semibold">
          <Database aria-hidden className="text-button-primary size-5" />
          Supabase · Column discovery
        </h2>
        <p className="text-text-neutral-secondary mt-1 text-xs">
          Latest scan of each approved table. Counts cover non-empty values
          visible to the database reader.
        </p>
      </CardHeader>
      <CardContent className="divide-border-neutral-secondary divide-y">
        {tables.map(({ id, attributes: { scope, overview } }) => {
          const run = overview.latest;
          return (
            <section key={id} className="pt-3 text-xs">
              <div className="text-text-neutral-secondary flex flex-wrap items-baseline justify-between gap-2">
                <span>
                  {scope.account} · {scope.name}
                </span>
                <span className="font-medium">
                  {run
                    ? (run.state === "COMPLETED"
                        ? run.coverage === "NONE"
                          ? "No verified coverage"
                          : readable(run.coverage) + " coverage"
                        : readable(run.state)) + (run.stale ? " · Stale" : "")
                    : "Not scanned"}
                </span>
              </div>
              {run?.summary.columns ? (
                <ColumnResults
                  columns={run.summary.columns}
                  labels={run.detector_labels}
                  table={scope.name}
                />
              ) : (
                <p className="py-3">No verified column results available.</p>
              )}
            </section>
          );
        })}
      </CardContent>
    </Card>
  );
}
