"use server";

import { z } from "zod";

import { requestAgent } from "@/lib/architecture/agent-request";
import {
  remediationInput,
  remediationJob,
  remediationSourceMessage,
} from "@/lib/architecture/remediation";
import { reviewId } from "@/lib/architecture/threat-review";

const submission = z.object({
  design: reviewId,
  revision: reviewId,
  finding: reviewId,
  key: reviewId,
});

const errorResponse = z.object({
  errors: z.array(z.object({ code: z.string() })),
});

function sourceIssue(payload: unknown) {
  const result = errorResponse.safeParse(payload);
  return result.success
    ? result.data.errors
        .map(({ code }) => remediationSourceMessage(code))
        .find(Boolean)
    : undefined;
}

export async function getRemediationInput(finding?: string) {
  try {
    if (finding !== undefined && !reviewId.safeParse(finding).success)
      return { input: null };
    const response = await requestAgent(
      "agent-jobs/remediation-input" +
        (finding ? "?finding_id=" + finding : ""),
    );
    const payload = await response.json();
    if (!response.ok) return { input: null, sourceIssue: sourceIssue(payload) };
    const item = remediationInput.safeParse(payload.data);
    return { input: item.success ? item.data : null };
  } catch {
    return { input: null };
  }
}

export async function submitRemediation(input: z.infer<typeof submission>) {
  const validated = submission.safeParse(input);
  if (!validated.success)
    return { error: "Choose the cited finding." } as const;
  const { design, revision, finding, key } = validated.data;
  try {
    const response = await requestAgent(
      "agent-jobs",
      "POST",
      {
        data: {
          type: "agent-jobs",
          attributes: {
            agent_key: "remediation_engineer",
            mode: "patch_proposal",
            scope: {
              design_id: design,
              architecture_version_id: revision,
              finding_id: finding,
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
        error: "A patch proposal is already active. Reopen it from history.",
      } as const;
    }
    const payload = await response.json();
    if (response.ok) {
      const result = remediationJob.safeParse(payload.data);
      if (result.success) return { job: result.data } as const;
    } else {
      const message = sourceIssue(payload);
      if (message) return { error: message } as const;
    }
  } catch {
    return { error: "The proposal could not be started. Try again." } as const;
  }
  return {
    error: "The source mapping is unavailable for this finding.",
  } as const;
}

export async function readRemediationJob(id: string, cancel = false) {
  if (!reviewId.safeParse(id).success) return null;
  try {
    const response = await requestAgent(
      "agent-jobs/" + id + (cancel ? "/cancel" : ""),
      cancel ? "POST" : "GET",
    );
    if (!response.ok) return null;
    const parsed = remediationJob.safeParse((await response.json()).data);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function listRemediationJobs(design: string) {
  if (!reviewId.safeParse(design).success) return [];
  const query = new URLSearchParams({
    "filter[design_id]": design,
    "filter[agent_key]": "remediation_engineer",
    "page[size]": "20",
  });
  try {
    const response = await requestAgent("agent-jobs?" + query);
    if (!response.ok) return [];
    const result = z
      .array(remediationJob)
      .safeParse((await response.json()).data);
    return result.success ? result.data : [];
  } catch {
    return [];
  }
}
