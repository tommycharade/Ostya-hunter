import { z } from "zod";

import { reviewId } from "@/lib/architecture/threat-review";

export const remediationInput = z.object({
  id: reviewId,
  attributes: z.object({
    design_id: reviewId,
    revision_id: reviewId,
    review_id: reviewId,
    can_start: z.boolean(),
    design_name: z.string(),
    revision_number: z.number(),
    check_id: z.string(),
    resource_arn: z.string(),
    repository: z.string(),
    template_path: z.string(),
    base_commit: z.string(),
  }),
});

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const worker = z.object({
  task_arn: z.string(),
  image_digest: z.string(),
  exit_code: z.literal(0),
});

export const remediationJob = z.object({
  id: reviewId,
  attributes: z.object({
    agent_key: z.literal("remediation_engineer"),
    state: z.enum([
      "queued",
      "dispatching",
      "running",
      "succeeded",
      "needs_input",
      "failed",
      "timed_out",
      "cancel_requested",
      "cancelled",
    ]),
    phase: z.enum(["editor", "validator"]).nullable(),
    failure_code: z.string(),
    inserted_at: z.string(),
    result: z
      .object({
        patch: z.string(),
        finding_id: reviewId,
        review_id: reviewId,
        rationale: z.string(),
        repository: z.string(),
        logical_id: z.string(),
        template_path: z.string(),
        verification_check: z.string(),
        verification: z.object({
          profile: z.string(),
          base_commit: z.string(),
          source_sha256: digest,
          candidate_sha256: digest,
          patch_sha256: digest,
          checks: z.array(z.string()),
        }),
        workers: z.object({ editor: worker, validator: worker }),
      })
      .nullable(),
  }),
});

export type RemediationInput = z.infer<typeof remediationInput>;
export type RemediationJob = z.infer<typeof remediationJob>;
export const remediationStateLabel = {
  queued: "Queued",
  dispatching: "Preparing Fargate task",
  running: "Running on Fargate",
  succeeded: "Patch verified",
  needs_input: "Source review needed",
  failed: "Patch verification failed",
  timed_out: "Task timed out",
  cancel_requested: "Cancelling task",
  cancelled: "Task cancelled",
} satisfies Record<RemediationJob["attributes"]["state"], string>;

export function remediationPending(job: RemediationJob) {
  return ["queued", "dispatching", "running", "cancel_requested"].includes(
    job.attributes.state,
  );
}

export function remediationSourceMessage(code: string) {
  switch (code) {
    case "stale-source-commit":
      return "The Git branch has moved. Approve a new source snapshot before generating a patch.";
    case "ambiguous-mapping":
      return "Multiple CloudFormation resources map to the same S3 bucket. Correct the mapping before generating a patch.";
  }
}
