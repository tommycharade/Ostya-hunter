"use client";

import Link from "next/link";
import { useId, useRef, useState, useTransition } from "react";

import {
  createCostComparison,
  readCostComparison,
} from "@/actions/architecture/cloud-cost";
import { Button } from "@/components/shadcn/button/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/shadcn/sheet/sheet";
import { useArchitectureJobPolling } from "@/hooks/use-architecture-job-polling";
import {
  AGENT_DRAWER,
  navigateAgentDrawer,
} from "@/lib/architecture/agent-drawer";
import {
  closedCostMonths,
  costFailure,
  costMetric,
  costMetricLabels,
  costPeriodLabel,
  pendingCost,
  type CostConnection,
  type CostJob,
  type CostMetric,
  type CostReport,
} from "@/lib/architecture/cloud-cost";

const states = {
  queued: "Queued for Cost Explorer",
  running: "Reading and reconciling AWS billing data",
  succeeded: "Reconciled with Cost Explorer",
  failed: "Comparison failed",
  needs_input: "Billing access or data required",
  timed_out: "Comparison timed out",
  cancelled: "Comparison cancelled",
};

function money(value: string, unit: string) {
  const [whole, decimal = ""] = value.split(".");
  return (
    whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") +
    "." +
    decimal.replace(/0+$/, "").padEnd(2, "0") +
    " " +
    unit
  );
}

function Comparison({ report, job }: { report: CostReport; job: CostJob }) {
  const [expanded, setExpanded] = useState(false);
  const count = expanded ? report.services.length : 8;
  const drivers = report.analysis.slots
    .map((slot) => report.services[slot - 1])
    .filter(Boolean);
  return (
    <section
      className="min-w-0 space-y-4"
      aria-label="Reconciled cost comparison"
    >
      <div>
        <h3 className="text-base font-semibold">
          {report.period ? "Month-to-date estimate" : "Account cost comparison"}
        </h3>
        <p className="text-text-neutral-secondary text-sm">
          AWS account {report.scope.account} · {costMetricLabels[report.metric]}
        </p>
      </div>
      <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {report.periods.map((period) => (
          <div
            key={period.start}
            className="border-border-neutral-secondary rounded-lg border p-3"
          >
            <dt className="text-text-neutral-secondary text-sm">
              {costPeriodLabel(period, report.period)}
            </dt>
            <dd className="mt-1 font-semibold break-all tabular-nums">
              {money(period.total, report.currency)}
            </dd>
            {period.estimated && (
              <dd className="text-text-neutral-secondary text-xs">
                AWS estimate
              </dd>
            )}
          </div>
        ))}
        <div className="border-border-neutral-secondary rounded-lg border p-3">
          <dt className="text-text-neutral-secondary text-sm">Change</dt>
          <dd className="mt-1 font-semibold break-all tabular-nums">
            {money(report.delta, report.currency)}
          </dd>
        </div>
      </dl>
      {report.charges && (
        <p className="text-text-neutral-secondary text-sm">
          {costPeriodLabel(report.periods[1], report.period)} · Before credits{" "}
          {money(report.charges.before_credits, report.currency)} · Credits{" "}
          {money(report.charges.credits, report.currency)}
        </p>
      )}
      {drivers.length > 0 && (
        <div>
          <h4 className="text-sm font-medium">Drivers of the change</h4>
          <ul className="text-text-neutral-secondary mt-1 list-inside list-disc text-sm">
            {drivers.map(({ service, delta }) => (
              <li className="break-words" key={service ?? ""}>
                {service ?? "Unallocated"} · {money(delta, report.currency)}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="border-border-neutral-secondary divide-border-neutral-secondary divide-y rounded-lg border">
        <h4 className="px-3 py-2 text-sm font-medium">Service breakdown</h4>
        {report.services.length === 0 && (
          <p className="text-text-neutral-secondary px-3 py-2 text-sm">
            AWS returned a zero total and no service charges.
          </p>
        )}
        {report.services.slice(0, count).map((row) => (
          <details className="px-3 py-2" key={row.service ?? ""}>
            <summary className="focus-visible:ring-ring cursor-pointer rounded-sm text-sm focus-visible:ring-2">
              <span className="break-words">
                {row.service ?? "Unallocated"}
              </span>
              <span className="text-text-neutral-secondary ml-2 break-all tabular-nums">
                {money(row.delta, report.currency)}
              </span>
            </summary>
            <dl className="text-text-neutral-secondary mt-2 ml-4 space-y-1 text-sm">
              <div>
                <dt>{costPeriodLabel(report.periods[0], report.period)}</dt>
                <dd className="break-all tabular-nums">
                  {money(row.baseline, report.currency)}
                </dd>
              </div>
              <div>
                <dt>{costPeriodLabel(report.periods[1], report.period)}</dt>
                <dd className="break-all tabular-nums">
                  {money(row.comparison, report.currency)}
                </dd>
              </div>
            </dl>
          </details>
        ))}
      </div>
      {report.services.length > 8 && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded
            ? "Show fewer services"
            : "Show all " + report.services.length + " services"}
        </Button>
      )}
      <p className="text-text-neutral-secondary text-xs">
        {report.source}. Service totals match a separate AWS account total for
        each period.
        {report.analysis.status === "runtime-unavailable" &&
          " AI highlights were unavailable. The report shows the largest changes."}
      </p>
      {job.attributes.has_report && (
        <Button asChild variant="outline" size="sm">
          <a href={"/api/agents/jobs/" + job.id + "/artifact"}>
            Download source evidence
          </a>
        </Button>
      )}
    </section>
  );
}

interface CloudCostDrawerProps {
  connections: CostConnection[] | null;
  initialJob: CostJob | null;
  history: CostJob[];
  open: boolean;
  enabled: boolean;
  onOpenChange: (open: boolean) => void;
}

export function CloudCostDrawer({
  connections,
  initialJob,
  history,
  open,
  enabled,
  onOpenChange,
}: CloudCostDrawerProps) {
  const id = useId();
  const [months] = useState(() => closedCostMonths());
  const [connection, chooseConnection] = useState(
    initialJob?.attributes.cost_connection_id ?? connections?.[0]?.id ?? "",
  );
  const initialMonths = initialJob?.attributes.result?.period
    ? undefined
    : initialJob?.attributes.result?.periods;
  const [baseline, chooseBaseline] = useState(
    initialMonths?.[0].start.slice(0, 7) ?? months[1].value,
  );
  const [comparison, chooseComparison] = useState(
    initialMonths?.[1].start.slice(0, 7) ?? months[0].value,
  );
  const [metric, chooseMetric] = useState<CostMetric>(
    initialJob?.attributes.result?.metric ?? "UnblendedCost",
  );
  const [job, setJob] = useState(
    initialJob ?? history.find(pendingCost) ?? null,
  );
  const [saved, setSaved] = useState(history);
  const [message, setMessage] = useState("");
  const [working, transition] = useTransition();
  const request = useRef<{ values: string; key: string } | null>(null);
  const pending = Boolean(job && pendingCost(job));
  const hasConnection = Boolean(
    connections?.some((item) => item.id === connection),
  );
  const locked = working || pending || !enabled;

  function show(next: CostJob) {
    setJob(next);
    setSaved((previous) =>
      [next, ...previous.filter((row) => row.id !== next.id)].slice(0, 10),
    );
  }

  useArchitectureJobPolling(
    job?.attributes.cost_connection_id ?? "",
    open && pending ? job?.id : undefined,
    3000,
    async (_connection, jobId, elapsed, active) => {
      const latest = await readCostComparison(jobId);
      if (!active()) return false;
      if (!latest) {
        setMessage(
          "Could not refresh the comparison. Open it again from saved comparisons.",
        );
        return elapsed < 30_000;
      }
      setMessage("");
      show(latest);
      return pendingCost(latest);
    },
  );

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hasConnection || locked) return;
    if (baseline >= comparison) {
      setMessage(
        "The baseline month must be earlier than the comparison month.",
      );
      return;
    }
    const values = [connection, baseline, comparison, metric].join("|");
    if (request.current?.values !== values) {
      request.current = { values, key: crypto.randomUUID() };
    }
    const key = request.current.key;
    setMessage("");
    transition(async () => {
      const result = await createCostComparison({
        connection,
        baseline,
        comparison,
        metric,
        key,
      });
      if ("job" in result && result.job) {
        request.current = null;
        show(result.job);
        navigateAgentDrawer(AGENT_DRAWER.COST_ANALYST, result.job.id);
      } else {
        setMessage(result.error);
      }
    });
  }

  function cancel() {
    if (!job || !pending || working) return;
    transition(async () => {
      const latest = await readCostComparison(job.id, true);
      if (latest) {
        setMessage("");
        show(latest);
      } else {
        setMessage("Could not cancel the comparison. Try again.");
      }
    });
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 p-0 sm:max-w-xl"
      >
        <SheetHeader className="border-border-neutral-secondary shrink-0 border-b px-5 py-4 pr-11 text-left">
          <SheetTitle>Cloud Cost Analyst</SheetTitle>
          <SheetDescription>
            Compare AWS account spending by service. Resource-level allocation
            is unavailable.
          </SheetDescription>
        </SheetHeader>
        <div className="min-h-0 min-w-0 flex-1 space-y-6 overflow-y-auto p-4 sm:p-5">
          {connections?.length ? (
            <form
              onSubmit={submit}
              className="space-y-3"
              aria-label="Compare cloud costs"
            >
              {job?.attributes.result?.period && (
                <p className="text-sm font-medium">
                  Start a separate comparison of closed months
                </p>
              )}
              <div className="space-y-1">
                <label
                  htmlFor={id + "-account"}
                  className="text-sm font-medium"
                >
                  AWS billing account
                </label>
                <Select
                  value={connection}
                  onValueChange={chooseConnection}
                  disabled={locked}
                >
                  <SelectTrigger id={id + "-account"} size="sm">
                    <SelectValue placeholder="Choose an AWS billing account" />
                  </SelectTrigger>
                  <SelectContent>
                    {connections.map(({ id, attributes }) => (
                      <SelectItem key={id} value={id}>
                        {attributes.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {[
                  {
                    key: "baseline",
                    label: "Baseline month",
                    value: baseline,
                    change: chooseBaseline,
                  },
                  {
                    key: "comparison",
                    label: "Comparison month",
                    value: comparison,
                    change: chooseComparison,
                  },
                ].map(({ key, label, value, change }) => (
                  <div key={key} className="space-y-1">
                    <label
                      className="text-sm font-medium"
                      htmlFor={id + "-" + key}
                    >
                      {label}
                    </label>
                    <Select
                      value={value}
                      onValueChange={change}
                      disabled={locked}
                    >
                      <SelectTrigger id={id + "-" + key} size="sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {months.map((month) => (
                          <SelectItem key={month.value} value={month.value}>
                            {month.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </div>
              <div className="space-y-1">
                <label className="text-sm font-medium" htmlFor={id + "-metric"}>
                  Cost metric
                </label>
                <Select
                  value={metric}
                  onValueChange={(value) =>
                    chooseMetric(costMetric.parse(value))
                  }
                  disabled={locked}
                >
                  <SelectTrigger id={id + "-metric"} size="sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(costMetricLabels).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button
                type="submit"
                size="sm"
                disabled={locked || !hasConnection}
              >
                {working && !pending ? "Starting comparison" : "Compare costs"}
              </Button>
            </form>
          ) : (
            <p className="text-text-neutral-secondary text-sm">
              {connections === null
                ? "Cloud Cost Analyst is unavailable for this workspace or role."
                : "There is no AWS billing connection available for this workspace."}
              {connections !== null && (
                <>
                  {" "}
                  Open{" "}
                  <Link className="underline" href="/providers">
                    Providers
                  </Link>{" "}
                  and choose AWS billing access from the connected account menu.
                </>
              )}
            </p>
          )}
          {message && (
            <p className="text-destructive text-sm" role="alert">
              {message}
            </p>
          )}
          {job && (
            <div className="space-y-3">
              <p className="text-sm font-medium" role="status">
                {states[job.attributes.state]}
              </p>
              {pending && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={working}
                  onClick={cancel}
                >
                  Cancel comparison
                </Button>
              )}
              {job.attributes.failure_code && (
                <p className="text-text-neutral-secondary text-sm">
                  {costFailure(job.attributes.failure_code)}
                </p>
              )}
              {job.attributes.result && (
                <Comparison
                  key={job.id}
                  report={job.attributes.result}
                  job={job}
                />
              )}
            </div>
          )}
          {saved.length > 0 && (
            <div className="space-y-2">
              <label htmlFor={id + "-history"} className="text-sm font-medium">
                Saved comparisons
              </label>
              <Select
                value={job?.id ?? ""}
                onValueChange={(selected) => {
                  const next = saved.find((row) => row.id === selected);
                  if (next) {
                    show(next);
                    setMessage("");
                    navigateAgentDrawer(AGENT_DRAWER.COST_ANALYST, next.id);
                  }
                }}
              >
                <SelectTrigger id={id + "-history"} size="sm">
                  <SelectValue placeholder="Open a saved comparison" />
                </SelectTrigger>
                <SelectContent>
                  {saved.map((row) => {
                    const report = row.attributes.result;
                    const label = report
                      ? costPeriodLabel(report.periods[0], report.period) +
                        " to " +
                        costPeriodLabel(report.periods[1], report.period) +
                        " · " +
                        costMetricLabels[report.metric]
                      : new Date(row.attributes.inserted_at).toLocaleString(
                          "en-GB",
                        ) +
                        " · " +
                        states[row.attributes.state];
                    return (
                      <SelectItem value={row.id} key={row.id}>
                        {label}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
