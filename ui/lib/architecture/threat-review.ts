import { z } from "zod";

export const reviewId = z.string().uuid();
const reference = z.object({
  kind: z.enum(["component", "flow", "finding"]),
  id: z.string().min(1).max(256),
});
const assessment = z.object({
  summary: z.string(),
  coverage: z.enum(["complete", "partial"]),
  gaps: z.array(z.string()),
  threats: z.array(
    z.object({
      fingerprint: z.string(),
      category: z.string(),
      title: z.string(),
      scenario: z.string(),
      severity: z.string(),
      confidence: z.string(),
      mitigation: z.string(),
      target: reference,
      evidence: z.array(reference),
    }),
  ),
  questions: z.array(z.object({ target: reference, question: z.string() })),
  comparison: z
    .object({
      new: z.array(z.string()),
      changed: z.array(z.string()),
      unchanged: z.array(z.string()),
      noLongerObserved: z.array(z.string()),
      coverageChanged: z.boolean(),
    })
    .optional(),
});

export const threatJob = z.object({
  id: reviewId,
  attributes: z.object({
    agent_key: z.literal("architecture_threat_modeller").optional(),
    design_id: reviewId,
    revision_id: reviewId,
    source_scan_id: reviewId,
    snapshot_id: reviewId.nullable(),
    evidence_time: z.string().nullable(),
    state: z.enum([
      "queued",
      "dispatching",
      "running",
      "succeeded",
      "partial",
      "needs_input",
      "failed",
      "timed_out",
      "cancel_requested",
      "cancelled",
    ]),
    failure_code: z.string(),
    termination_status: z.string(),
    inserted_at: z.string(),
    has_report: z.boolean(),
    result: assessment.nullable(),
  }),
});

export type ThreatJob = z.infer<typeof threatJob>;

export function threatJobPending(job: ThreatJob) {
  return ["queued", "dispatching", "running", "cancel_requested"].includes(
    job.attributes.state,
  );
}

export const threatStateLabel = {
  queued: "Queued",
  dispatching: "Preparing review",
  running: "Reviewing evidence",
  succeeded: "Review ready",
  partial: "Review ready with coverage gaps",
  needs_input: "Design update needed",
  failed: "Review failed",
  timed_out: "Review timed out",
  cancel_requested: "Cancelling review",
  cancelled: "Review cancelled",
} satisfies Record<ThreatJob["attributes"]["state"], string>;
