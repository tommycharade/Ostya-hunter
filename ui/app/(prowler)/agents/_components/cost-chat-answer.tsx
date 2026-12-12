"use client";

import { ChartNoAxesCombined } from "lucide-react";
import { useState } from "react";

import { readCostComparison } from "@/actions/architecture/cloud-cost";
import { Button } from "@/components/shadcn/button/button";
import { useArchitectureJobPolling } from "@/hooks/use-architecture-job-polling";
import {
  costFailure,
  costMetricLabels,
  costPeriodLabel,
  pendingCost,
  type CostConnection,
  type CostJob,
  type CostReport,
} from "@/lib/architecture/cloud-cost";

import {
  chatMoney,
  describeMovement,
  isZero,
  type CostQuery,
} from "../_lib/cost-question";

export interface CostReply {
  query?: CostQuery;
  history?: CostJob[] | null;
  job?: CostJob;
  error?: string;
}

function reportMatches(report: CostReport, query: CostQuery) {
  return (
    report.metric === query.metric &&
    Boolean(query.monthToDate) === (report.period === "month_to_date") &&
    report.periods[0].start === query.baseline + "-01" &&
    report.periods[1].start === query.comparison + "-01"
  );
}

function CostSummary({
  report,
  query,
  label,
}: {
  report: CostReport;
  query: CostQuery;
  label: string;
}) {
  const [start, end] = report.periods;
  const currency = report.currency;
  const changed = report.services.filter((row) => !isZero(row.delta));
  const rising = changed.filter((row) => !row.delta.startsWith("-"));
  const falling = changed.filter((row) => row.delta.startsWith("-"));
  const focus = query.service;
  const selected = focus
    ? report.services.filter(
        (row) =>
          row.service?.toLowerCase().includes(focus) ||
          (focus === "elastic compute cloud" && row.service === "EC2 - Other"),
      )
    : null;
  // Keep the answer visible above the composer. The full report is available on demand.
  const drivers = selected ?? [...rising.slice(0, 1), ...falling.slice(0, 1)];
  const [before, after] = [
    costPeriodLabel(start, report.period),
    costPeriodLabel(end, report.period),
  ];
  const primary = selected?.length === 1 ? selected[0] : undefined;
  const subject = primary?.service ?? "AWS spending";
  const charges =
    !focus &&
    query.monthToDate &&
    report.charges?.credits.startsWith("-") &&
    !isZero(report.charges.credits)
      ? report.charges
      : undefined;
  const netCredit = end.total.startsWith("-") && !isZero(end.total);
  const magnitude = end.total.replace(/^-/, "");
  const netAmount =
    !isZero(magnitude) && magnitude.startsWith("0.00")
      ? "less than 0.01 " + currency
      : chatMoney(magnitude, currency);
  return (
    <>
      {selected && !selected.length ? (
        <p>
          Cost Explorer didn’t list this service for {before} or {after}. Its
          cost is unknown.
        </p>
      ) : (
        <>
          {selected && selected.length > 1 ? (
            <p>
              Cost Explorer separates these charges. Here’s how each changed
              from {before} to {after}.
            </p>
          ) : charges ? (
            <p className="text-pretty">
              Estimated AWS spend for {after} is{" "}
              <strong>
                {chatMoney(charges.before_credits, currency)} before credits
              </strong>
              . AWS applied {chatMoney(charges.credits.slice(1), currency)} in
              credits, leaving{" "}
              {netCredit ? "a net credit of " : "a net cost of "}
              {netAmount}. Recent charges may still be missing.
            </p>
          ) : query.monthToDate ? (
            <p className="text-pretty">
              {subject} for {after} is estimated at{" "}
              <strong>
                {chatMoney(primary?.comparison ?? end.total, currency)}
              </strong>
              . For {before}, it was{" "}
              {chatMoney(primary?.baseline ?? start.total, currency)}. Recent
              charges may still be missing.
            </p>
          ) : (
            <p className="text-pretty">
              {subject}{" "}
              <strong>
                {describeMovement(primary?.delta ?? report.delta, currency)}
              </strong>
              {" from "}
              {chatMoney(primary?.baseline ?? start.total, currency)} in{" "}
              {before} to{" "}
              {chatMoney(primary?.comparison ?? end.total, currency)} in {after}
              .
            </p>
          )}
          {!primary && !charges && drivers.length > 0 && (
            <div className="flex min-w-0 flex-col gap-1">
              <p className="text-text-neutral-secondary font-medium">
                {selected
                  ? "Matching service charges"
                  : "Largest service changes"}
              </p>
              <dl className="divide-border-neutral-secondary divide-y tabular-nums">
                {drivers.map((row) => (
                  <div
                    key={row.service ?? ""}
                    className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1"
                  >
                    <dt className="min-w-0 [overflow-wrap:anywhere]">
                      {row.service ?? "Unallocated charges"}
                    </dt>
                    <dd className="ml-auto font-medium">
                      {selected && selected.length > 1 && (
                        <span className="font-normal">
                          {chatMoney(row.baseline, currency)} to{" "}
                          {chatMoney(row.comparison, currency)} ·{" "}
                        </span>
                      )}
                      {!isZero(row.delta) && !row.delta.startsWith("-")
                        ? "+"
                        : ""}
                      {chatMoney(row.delta, currency)}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </>
      )}
      <p className="text-text-neutral-secondary text-xs leading-5 [overflow-wrap:anywhere]">
        AWS Cost Explorer · {label} · {costMetricLabels[report.metric]}
        {report.periods.some((period) => period.estimated)
          ? " · AWS estimate"
          : ""}
        {" · Rounded for display"}
        {report.fetched_at
          ? " · Retrieved " +
            new Date(report.fetched_at).toLocaleString("en-GB", {
              dateStyle: "medium",
              timeStyle: "short",
              timeZone: "UTC",
            }) +
            " UTC"
          : ""}
      </p>
    </>
  );
}

export function CostHistoryAnswer({
  jobs,
  connections,
  onDetails,
}: {
  jobs: CostJob[] | null;
  connections: CostConnection[] | null;
  onDetails: (job: CostJob) => void;
}) {
  const [selected, setSelected] = useState<CostJob | null>(null);
  if (selected)
    return (
      <div className="flex min-w-0 flex-col items-start gap-2">
        <SavedCostAnswer
          key={selected.id}
          initialJob={selected}
          connections={connections}
          onDetails={onDetails}
        />
        <Button
          variant="link"
          size="link-xs"
          type="button"
          onClick={() => setSelected(null)}
        >
          Back to saved comparisons
        </Button>
      </div>
    );
  return (
    <section
      aria-label="Saved comparisons"
      className="mt-2 flex w-full max-w-xl min-w-0 flex-col gap-2 text-sm"
    >
      <h3 className="text-text-lighthouse flex items-center gap-2 font-semibold">
        <ChartNoAxesCombined aria-hidden="true" className="size-4" /> Cloud Cost
        Analyst
      </h3>
      <p role="status">
        {!jobs
          ? "Loading saved comparisons…"
          : jobs.length
            ? "Choose a saved comparison to read it here."
            : "There are no saved comparisons yet. Ask about your AWS spend to get started."}
      </p>
      {jobs && jobs.length > 0 && (
        <ul className="flex max-h-52 min-w-0 flex-col gap-2 overflow-y-auto p-1">
          {jobs.map((job) => {
            const report = job.attributes.result;
            const account = connections?.find(
              (c) => c.id === job.attributes.cost_connection_id,
            );
            const date = new Date(job.attributes.inserted_at).toLocaleString(
              "en-GB",
              { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" },
            );
            const title = report
              ? report.period
                ? costPeriodLabel(report.periods[1], report.period) +
                  " · Month to date"
                : costPeriodLabel(report.periods[0]) +
                  " to " +
                  costPeriodLabel(report.periods[1])
              : "Comparison · " + job.attributes.state.replaceAll("_", " ");
            return (
              <li key={job.id}>
                <Button
                  type="button"
                  variant="outline"
                  className="h-auto w-full min-w-0 flex-col items-start gap-1 px-3 py-2 text-left whitespace-normal"
                  onClick={() => setSelected(job)}
                >
                  <span className="max-w-full [overflow-wrap:anywhere]">
                    {title}
                  </span>
                  <span className="text-text-neutral-secondary max-w-full text-xs font-normal [overflow-wrap:anywhere]">
                    {account?.attributes.label} ·{" "}
                    {report && costMetricLabels[report.metric] + " · "}
                    {date} UTC
                  </span>
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function SavedCostAnswer({
  initialJob,
  connections,
  onDetails,
}: {
  initialJob: CostJob;
  connections: CostConnection[] | null;
  onDetails: (job: CostJob) => void;
}) {
  const [job, setJob] = useState(initialJob);
  const report = job.attributes.result;
  const connection = connections?.find(
    (item) => item.id === job.attributes.cost_connection_id,
  );
  if (
    !connection ||
    (report && report.scope.account !== connection.attributes.account)
  ) {
    return (
      <p role="status" className="text-sm">
        This saved comparison is unavailable. Ask a new question below.
      </p>
    );
  }
  const query = report
    ? {
        connection: connection.id,
        baseline: report.periods[0].start.slice(0, 7),
        comparison: report.periods[1].start.slice(0, 7),
        metric: report.metric,
        monthToDate: report.period === "month_to_date",
      }
    : undefined;
  return (
    <CostChatAnswer
      reply={{ job, query }}
      label={connection.attributes.label}
      onChange={setJob}
      onDetails={onDetails}
      saved
    />
  );
}

export function CostChatAnswer({
  reply,
  saved,
  label,
  onChange,
  onDetails,
}: {
  reply: CostReply;
  saved?: boolean;
  label: string;
  onChange: (job: CostJob) => void;
  onDetails: (job: CostJob) => void;
}) {
  const { job, error, query } = reply;
  const [problem, setProblem] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const pending = Boolean(job && pendingCost(job));
  const connection = query?.connection ?? job?.attributes.cost_connection_id;
  useArchitectureJobPolling(
    connection ?? "",
    pending ? job?.id : undefined,
    2500,
    async (scope, id, elapsed, active) => {
      const next = await readCostComparison(id).catch(() => null);
      if (!active()) return false;
      if (
        !next ||
        next.id !== id ||
        next.attributes.cost_connection_id !== scope
      ) {
        setProblem("I couldn’t refresh those costs. Try again in a moment.");
        return elapsed < 30000;
      }
      setProblem("");
      onChange(next);
      return pendingCost(next);
    },
  );
  async function cancel() {
    if (!job || !pending) return;
    setCancelling(true);
    const next = await readCostComparison(job.id, true).catch(() => null);
    setCancelling(false);
    if (
      next?.id === job.id &&
      next.attributes.cost_connection_id === connection
    ) {
      setProblem("");
      onChange(next);
    } else
      setProblem("I couldn’t confirm cancellation. Check saved comparisons.");
  }
  const report = job?.attributes.result;
  const ready =
    job?.attributes.state === "succeeded" &&
    report &&
    query &&
    job.attributes.cost_connection_id === query.connection &&
    reportMatches(report, query);
  return (
    <section
      aria-label="Cloud Cost Analyst answer"
      className="mt-2 flex w-full max-w-xl min-w-0 flex-col items-start gap-2 text-sm leading-relaxed"
    >
      <h3 className="text-text-lighthouse flex items-center gap-2 font-semibold">
        <ChartNoAxesCombined aria-hidden="true" className="size-4" />
        Cloud Cost Analyst
      </h3>
      <div
        aria-live="polite"
        aria-atomic="true"
        className="flex w-full min-w-0 flex-col gap-2"
      >
        {saved && (
          <p className="text-text-neutral-secondary text-xs">
            Saved comparison
          </p>
        )}
        {error ? (
          <p>{error}</p>
        ) : !job ? (
          <p>Starting your comparison…</p>
        ) : pending ? (
          <p>
            {job.attributes.state === "queued"
              ? "Waiting for Cost Explorer…"
              : "Checking the service breakdown against your AWS totals…"}
          </p>
        ) : ready ? (
          <CostSummary report={report} query={query} label={label} />
        ) : (
          <p>
            {job.attributes.state === "cancelled"
              ? "Comparison cancelled."
              : costFailure(job.attributes.failure_code)}
          </p>
        )}
        {problem && pending && <p>{problem}</p>}
      </div>
      {pending && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={cancel}
          disabled={cancelling}
        >
          Cancel comparison
        </Button>
      )}
      {ready && job && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onDetails(job)}
        >
          View cost details
        </Button>
      )}
    </section>
  );
}
