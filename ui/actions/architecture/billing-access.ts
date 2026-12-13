"use server";

import { z } from "zod";

import { requestAgent } from "@/lib/architecture/agent-request";
import { reviewId } from "@/lib/architecture/threat-review";

const token = z.string().regex(/^[0-9a-f]{64}$/);
const operationSchema = z.enum(["status", "prepare", "verify", "disable"]);
const resultSchema = z.object({
  state: z.enum(["off", "pending", "enabled", "managed"]),
  setup: token.optional(),
  template: z
    .object({
      Resources: z
        .object({
          BillingReader: z
            .object({ Type: z.literal("AWS::IAM::Role") })
            .passthrough(),
        })
        .strict(),
    })
    .passthrough()
    .optional(),
  error: z.enum(["access-denied", "unsafe-trust", "unavailable"]).optional(),
});

export async function billingAccess(
  providerId: string,
  operation: z.infer<typeof operationSchema>,
  setup?: string,
): Promise<
  | z.infer<typeof resultSchema>
  | { error: "stale" | "forbidden" | "unavailable" | "offline" }
> {
  if (
    !reviewId.safeParse(providerId).success ||
    !operationSchema.safeParse(operation).success ||
    (operation === "verify" || operation === "disable"
      ? !token.safeParse(setup).success
      : setup !== undefined)
  ) {
    return { error: "stale" };
  }
  try {
    const response = await requestAgent("agent-jobs/cost-onboarding", "POST", {
      data: {
        type: "agent-jobs",
        attributes: { provider_id: providerId, operation, setup },
      },
    });
    if (response.status === 403) return { error: "forbidden" };
    if (response.status === 404) return { error: "offline" };
    if (response.status === 409) return { error: "stale" };
    if (response.ok) {
      const data = (await response.json()).data;
      const parsed = resultSchema.safeParse(data?.attributes);
      if (
        data?.id === providerId &&
        data.type === "cost-onboarding" &&
        parsed.success
      )
        return parsed.data;
    }
  } catch {
    // Never send raw AWS or API errors to the browser.
  }
  return { error: "unavailable" };
}
