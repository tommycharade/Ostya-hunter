"use server";

import { z } from "zod";

import { requestAgent } from "@/lib/architecture/agent-request";
import { reviewId, threatJob } from "@/lib/architecture/threat-review";

const idempotency = z.object({
  design: reviewId,
  revision: reviewId,
  key: reviewId,
  baseline: reviewId.optional(),
});

export async function threatAvailability() {
  try {
    const response = await requestAgent("agents");
    if (!response.ok) return { available: false, canStart: false };
    const { data } = await response.json();
    const item = Array.isArray(data)
      ? data.find(
          (entry) =>
            entry.id === "architecture_threat_modeller" ||
            entry.attributes?.agent_key === "architecture_threat_modeller",
        )
      : null;
    return {
      available: item?.attributes?.available === true,
      canStart: item?.attributes?.can_start === true,
    };
  } catch {
    return { available: false, canStart: false };
  }
}

export async function startThreatReview(input: z.infer<typeof idempotency>) {
  const validated = idempotency.safeParse(input);
  if (!validated.success)
    return { error: "Choose a saved AWS design revision." } as const;
  const { design, revision, key, baseline } = validated.data;
  try {
    const response = await requestAgent(
      "agent-jobs",
      "POST",
      {
        data: {
          type: "agent-jobs",
          attributes: {
            agent_key: "architecture_threat_modeller",
            mode: "design",
            scope: {
              design_id: design,
              architecture_version_id: revision,
              ...(baseline ? { baseline_assessment_id: baseline } : {}),
            },
          },
        },
      },
      key,
    );
    if (response.status === 429)
      return {
        error: "Your organisation has reached this agent’s monthly run limit.",
      } as const;
    if (response.status === 409) {
      return {
        error: "A review is already active. Open it from review history.",
      } as const;
    }
    if (!response.ok)
      return {
        error: "This design revision is unavailable for review.",
      } as const;
    const job = threatJob.safeParse((await response.json()).data);
    if (job.success) return { job: job.data } as const;
  } catch {
    return { error: "The review could not be started. Try again." } as const;
  }
  return {
    error: "The review response was unavailable. Check review history.",
  } as const;
}

export async function readThreatReview(id: string, cancel = false) {
  if (!reviewId.safeParse(id).success) return null;
  try {
    const response = await requestAgent(
      `agent-jobs/${id}${cancel ? "/cancel" : ""}`,
      cancel ? "POST" : "GET",
    );
    if (!response.ok) return null;
    const job = threatJob.safeParse((await response.json()).data);
    return job.success ? job.data : null;
  } catch {
    return null;
  }
}

export async function listThreatReviews(design: string) {
  if (!reviewId.safeParse(design).success) return [];
  const query = new URLSearchParams({
    "filter[design_id]": design,
    "filter[agent_key]": "architecture_threat_modeller",
    "page[size]": "20",
  });
  try {
    const response = await requestAgent(`agent-jobs?${query}`);
    if (!response.ok) return [];
    const parsed = z.array(threatJob).safeParse((await response.json()).data);
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}
