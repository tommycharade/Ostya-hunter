"use server";

import { z } from "zod";

import { requestAgent } from "@/lib/architecture/agent-request";
import {
  costConnection,
  costJob,
  costSubmission,
} from "@/lib/architecture/cloud-cost";
import { reviewId } from "@/lib/architecture/threat-review";

export async function listCostConnections() {
  try {
    const response = await requestAgent("agent-jobs/cost-connections");
    if (response.status === 401) return "expired" as const;
    if (!response.ok) return null;
    const parsed = z
      .array(costConnection)
      .safeParse((await response.json()).data);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function listCostComparisons() {
  const query = new URLSearchParams({
    "filter[agent_key]": "cloud_cost_analyst",
    "page[size]": "10",
  });
  try {
    const response = await requestAgent("agent-jobs?" + query);
    if (!response.ok) return null;
    const parsed = z.array(costJob).safeParse((await response.json()).data);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function readCostComparison(id: string, cancel = false) {
  if (!reviewId.safeParse(id).success) return null;
  try {
    const response = await requestAgent(
      "agent-jobs/" + id + (cancel ? "/cancel" : ""),
      cancel ? "POST" : "GET",
    );
    if (!response.ok) return null;
    const parsed = costJob.safeParse((await response.json()).data);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function createCostComparison(
  input: z.infer<typeof costSubmission>,
) {
  const validated = costSubmission.safeParse(input);
  if (!validated.success || input.baseline >= input.comparison) {
    return {
      error: "Choose two closed months in chronological order.",
    } as const;
  }
  const { connection, baseline, comparison, metric, key } = validated.data;
  try {
    const response = await requestAgent(
      "agent-jobs",
      "POST",
      {
        data: {
          type: "agent-jobs",
          attributes: {
            agent_key: "cloud_cost_analyst",
            mode: "account_cost_comparison",
            scope: {
              connection_id: connection,
              ...(validated.data.monthToDate
                ? { period: "month_to_date" }
                : { baseline_month: baseline, comparison_month: comparison }),
              metric,
            },
          },
        },
      },
      key,
    );
    if (response.status === 401)
      return {
        error: "Your session expired. Sign in again to check AWS costs.",
      } as const;
    if (response.status === 429)
      return {
        error: "Your organisation has reached this agent’s monthly run limit.",
      } as const;
    if (response.status === 409) {
      return {
        error: "A cost comparison is already running in this workspace.",
      } as const;
    }
    if (response.status === 403 || response.status === 404) {
      return {
        error: "This billing connection is unavailable for your account.",
      } as const;
    }
    if (response.ok) {
      const parsed = costJob.safeParse((await response.json()).data);
      if (parsed.success) return { job: parsed.data } as const;
    }
  } catch {
    // A retry can reuse the same idempotency key.
  }
  return { error: "The cost comparison could not start. Try again." } as const;
}
