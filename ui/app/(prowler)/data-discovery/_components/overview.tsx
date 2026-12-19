import {
  ChevronRight,
  CircleHelp,
  Database,
  Scan,
  ShieldAlert,
} from "lucide-react";

import {
  entity,
  countLabel,
  readable,
} from "@/app/(prowler)/data-discovery/_lib/assessment";
import type { Issue, Source } from "@/app/(prowler)/data-discovery/_lib/schema";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
} from "@/components/shadcn";
import { cn } from "@/lib/utils";

import { SupabaseOverview } from "./column-results";

export interface Finding {
  source: Source;
  issue: Issue;
}
export function Findings({
  items,
  open,
}: {
  items: Finding[];
  open: (item: Finding) => void;
}) {
  return (
    <div className="divide-border-neutral-secondary divide-y">
      {items.map((item) => {
        const { issue, source } = item;
        const violation = issue.rule === "prohibit";
        return (
          <button
            key={issue.id}
            className="hover:bg-bg-neutral-tertiary focus-visible:ring-button-primary flex w-full min-w-0 items-center gap-2 px-3 py-4 text-left focus-visible:ring-2 focus-visible:ring-inset"
            onClick={() => open(item)}
          >
            {violation ? (
              <ShieldAlert className="text-text-error-primary size-5 shrink-0" />
            ) : (
              <CircleHelp className="text-text-warning-primary size-5 shrink-0" />
            )}
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <strong className="text-sm font-semibold">
                {entity(issue.entity, issue.run.detector_labels)}
              </strong>
              <span className="text-text-neutral-tertiary truncate text-xs">
                {source.attributes.scope.name} · {issue.owner || "Unassigned"}
              </span>
              <span className="text-text-neutral-secondary text-xs">
                {readable(issue.status)} ·{" "}
                {countLabel(
                  issue.run.summary.matches?.[issue.entity],
                  "occurrence",
                )}
              </span>
            </span>
            <Badge variant={violation ? "error-outline" : "warning"}>
              {violation ? "Violation" : "Review"}
            </Badge>
            <ChevronRight className="size-4 shrink-0" />
          </button>
        );
      })}
      {!items.length && (
        <p className="text-text-neutral-tertiary p-5 text-sm">
          No findings in this view. Check coverage before drawing conclusions.
        </p>
      )}
    </div>
  );
}

function Coverage({ rows }: { rows: Source[] }) {
  return (
    <Card variant="base" className="min-w-0 gap-4">
      <CardHeader>
        <h2 className="font-semibold">Know what was inspected</h2>
        <p className="text-text-neutral-tertiary text-xs">
          Latest inspection of each selected scope
        </p>
      </CardHeader>
      <CardContent className="divide-border-neutral-secondary flex flex-col divide-y">
        {(["s3", "logs", "supabase"] as const).map((kind) => {
          const group = rows.filter((r) => r.attributes.scope.kind === kind);
          if (
            !group.length &&
            (kind === "supabase" ||
              rows.every((r) => r.attributes.scope.kind === "supabase"))
          )
            return null;
          const totals = group.reduce(
            (
              acc,
              {
                attributes: {
                  overview: { latest },
                },
              },
            ) => {
              const s = latest?.summary;
              acc.selected += s?.selected ?? 0;
              acc.full += s?.outcomes?.FULL ?? 0;
              acc.skipped += s?.outcomes?.SAMPLED_OUT ?? 0;
              if (!s?.enumerated) acc.unknown++;
              return acc;
            },
            { selected: 0, full: 0, skipped: 0, unknown: 0 },
          );
          const { selected, full, skipped, unknown } = totals;
          return (
            <div key={kind} className="flex flex-col gap-3 py-5 first:pt-1">
              <div className="flex flex-wrap items-baseline justify-between gap-1">
                <h3 className="text-sm font-semibold">
                  {kind === "supabase"
                    ? "Supabase rows"
                    : kind === "s3"
                      ? "S3 objects"
                      : "CloudWatch events"}
                </h3>
                <span className="text-text-neutral-tertiary text-xs">
                  {selected.toLocaleString("en-GB")} selected
                </span>
              </div>
              <div
                className="bg-border-neutral-tertiary flex h-2 overflow-hidden rounded-full"
                aria-hidden="true"
              >
                <div
                  className="bg-button-primary"
                  style={{ width: (100 * full) / (selected || 1) + "%" }}
                />
                <div
                  className="bg-bg-warning"
                  style={{ width: (100 * skipped) / (selected || 1) + "%" }}
                />
              </div>
              <div className="text-text-neutral-secondary flex flex-wrap justify-between gap-2 text-xs">
                <span>{full.toLocaleString("en-GB")} full</span>
                <span>{skipped} sampled out</span>
                <span>{countLabel(selected - full - skipped, "gap")}</span>
              </div>
              {(!group.length || unknown > 0 || kind === "logs") && (
                <p className="text-text-neutral-tertiary text-xs">
                  {!group.length
                    ? "No sources selected"
                    : unknown
                      ? unknown + " scopes with unknown totals"
                      : "Masked events only. Late arrivals may be missing."}
                </p>
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

export function Overview({
  rows,
  items,
  open,
  go,
}: {
  rows: Source[];
  items: Finding[];
  open: (item: Finding) => void;
  go: (tab: string) => void;
}) {
  const pending = items.filter(({ issue }) =>
    ["OPEN", "INVESTIGATING"].includes(issue.status),
  );
  const violations = pending.filter(({ issue }) => issue.rule === "prohibit");
  const connected = rows.filter(
    (r) => r.attributes.validated && r.attributes.enabled,
  );
  const gaps = connected.filter(
    (r) => r.attributes.overview.latest?.coverage !== "FULL",
  );
  const supabaseCount = connected.filter(
    (r) => r.attributes.scope.kind === "supabase",
  ).length;
  const metrics = [
    {
      title: "Open policy violations",
      value: violations.length,
      icon: ShieldAlert,
      colour: "text-text-error-primary",
      detail: "Prohibited data observed",
    },
    {
      title: "Needs clarification",
      value: pending.length - violations.length,
      icon: CircleHelp,
      colour: "text-text-warning-primary",
      detail: "Business purpose to confirm",
    },
    {
      title: "Connected data sources",
      value: connected.length,
      icon: Database,
      colour: "text-button-primary",
      detail:
        supabaseCount && supabaseCount === connected.length
          ? countLabel(supabaseCount, "Supabase table")
          : connected.filter((r) => r.attributes.scope.kind === "s3").length +
            " S3 · " +
            connected.filter((r) => r.attributes.scope.kind === "logs").length +
            " CloudWatch" +
            (supabaseCount ? " · " + supabaseCount + " Supabase" : ""),
    },
    {
      title: "Sources with scan gaps",
      value: gaps.length,
      icon: Scan,
      colour: "",
      detail: "Partial, sampled or unassessed",
    },
  ];
  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {metrics.map(({ title, icon: Icon, value, colour, detail }) => (
          <Card variant="base" key={title} className="min-w-0 gap-3">
            <CardHeader>
              <h2 className="text-text-neutral-secondary flex items-center justify-between gap-1 text-sm">
                {title}
                <Icon
                  aria-hidden
                  className="text-text-neutral-tertiary hidden size-4 shrink-0 sm:block"
                />
              </h2>
            </CardHeader>
            <CardContent className="mt-auto flex flex-col gap-2">
              <strong
                className={cn(
                  "text-3xl font-semibold tabular-nums",
                  value > 0 && colour,
                )}
              >
                {value}
              </strong>
              <span className="text-text-neutral-tertiary text-xs">
                {detail}
              </span>
            </CardContent>
          </Card>
        ))}
      </div>
      <SupabaseOverview rows={rows} />
      <div className="grid items-start gap-4 md:grid-cols-[1.25fr_1fr]">
        <Card className="border-border-neutral-secondary bg-bg-neutral-secondary min-w-0 gap-0">
          <CardHeader className="border-border-neutral-secondary flex flex-wrap items-center justify-between gap-2 border-b p-4">
            <div>
              <h2 className="font-semibold">Prioritise your next action</h2>
              <p className="text-text-neutral-tertiary mt-1 text-xs">
                Open issues by policy assessment
              </p>
            </div>
            <Button
              variant="link"
              size="link-sm"
              onClick={() => go("Findings")}
            >
              View findings
            </Button>
          </CardHeader>
          <CardContent>
            <Findings items={pending.slice(0, 5)} open={open} />
          </CardContent>
        </Card>
        <Coverage rows={rows} />
      </div>
    </div>
  );
}
