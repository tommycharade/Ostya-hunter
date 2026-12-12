import { z } from "zod";

import { reviewId } from "@/lib/architecture/threat-review";

export const costMetricLabels = {
  UnblendedCost: "Unblended cost",
  AmortizedCost: "Amortized cost",
} as const;

export const costMetric = z.enum(["UnblendedCost", "AmortizedCost"]);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const decimal = z.string().regex(/^-?\d+(?:\.\d+)?$/);
const accountId = z.string().regex(/^\d{12}$/);
const utc = new Intl.DateTimeFormat("en-GB", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

export const costConnection = z.object({
  id: reviewId,
  type: z.literal("cost-connections"),
  attributes: z.object({ account: accountId, label: z.string() }),
});

const costPeriod = z.object({
  start: z.iso.date(),
  end_exclusive: z.iso.date(),
  total: decimal,
  estimated: z.boolean(),
  reconciled: z.literal(true),
});

export const costReport = z.object({
  fetched_at: z.iso.datetime({ offset: true }).optional(),
  source: z.literal("AWS Cost Explorer GetCostAndUsage"),
  metric: costMetric,
  currency: z.string().regex(/^[A-Z]{3}$/),
  scope: z.object({
    level: z.literal("account"),
    account: accountId,
    resource_allocation: z.literal("unavailable"),
  }),
  period: z.literal("month_to_date").optional(),
  charges: z.object({ before_credits: decimal, credits: decimal }).optional(),
  periods: z.tuple([costPeriod, costPeriod]),
  delta: decimal,
  services: z.array(
    z.object({
      service: z.string().nullable(),
      baseline: decimal,
      comparison: decimal,
      delta: decimal,
    }),
  ),
  analysis: z.object({
    status: z.enum(["agentcore", "deterministic", "runtime-unavailable"]),
    slots: z.array(z.number().int().min(1).max(5)).max(3),
  }),
});

export const costJob = z.object({
  id: reviewId,
  type: z.literal("agent-jobs"),
  attributes: z.object({
    agent_key: z.literal("cloud_cost_analyst"),
    state: z.enum([
      "queued",
      "running",
      "succeeded",
      "needs_input",
      "failed",
      "timed_out",
      "cancelled",
    ]),
    cost_connection_id: reviewId,
    inserted_at: z.iso.datetime({ offset: true }),
    failure_code: z.string(),
    has_report: z.boolean(),
    result: costReport.nullable(),
  }),
});

export const costSubmission = z.object({
  connection: reviewId,
  monthToDate: z.boolean().optional(),
  comparison: month,
  baseline: month,
  metric: costMetric,
  key: reviewId,
});

export type CostReport = z.infer<typeof costReport>;
export type CostJob = z.infer<typeof costJob>;
export type CostConnection = z.infer<typeof costConnection>;
export type CostMetric = z.infer<typeof costMetric>;

export function pendingCost(job: CostJob) {
  return (
    job.attributes.state === "queued" || job.attributes.state === "running"
  );
}

export function costMonthLabel(date: string) {
  return utc.format(new Date(date + "T00:00:00Z"));
}

export function costPeriodLabel(
  period: CostReport["periods"][number],
  kind?: CostReport["period"],
) {
  if (!kind) return costMonthLabel(period.start);
  const last = new Date(period.end_exclusive + "T00:00:00Z");
  last.setUTCDate(last.getUTCDate() - 1);
  return (
    (last.getUTCDate() === 1 ? "1 " : "1–" + last.getUTCDate() + " ") +
    costMonthLabel(period.start)
  );
}

export function closedCostMonths(now = new Date()) {
  return Array.from({ length: 12 }, (_, offset) => {
    const start = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset - 1, 1),
    ).toISOString();
    return {
      value: start.slice(0, 7),
      label: costMonthLabel(start.slice(0, 10)),
    };
  });
}

export function costFailure(code: string) {
  switch (code) {
    case "cost-access-denied":
      return "AWS denied the billing read. Ask a billing administrator to check this connection’s role and billing view.";
    case "cost-scope-revoked":
      return "Access to this billing connection changed while the comparison was running.";
    case "cost-data-unavailable":
      return "AWS hasn’t supplied billing data for the selected period. Try again later.";
    case "cost-unreconciled":
      return "The AWS service breakdown and account total differ. Run the comparison again after the billing data refreshes.";
    case "cost-mixed-units":
      return "AWS returned more than one currency in the comparison.";
    case "cost-query-limit":
      return "The service breakdown exceeded the comparison limit.";
    case "cost-timeout":
      return "The billing comparison timed out. Try again.";
    default:
      return "The billing comparison could not finish. Try again.";
  }
}
