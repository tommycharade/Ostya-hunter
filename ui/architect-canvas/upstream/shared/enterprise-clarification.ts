import { z } from "zod";

// This identifies a saved dependency, never authorises adoption or publication.
export const enterpriseClarificationSchema = z.object({
  capabilityId: z.string().uuid(),
  revisionId: z.string().uuid(),
}).strict();
export type EnterpriseClarification = z.infer<typeof enterpriseClarificationSchema>;
export type EnterpriseFollowUp = EnterpriseClarification & { sourceSha256: string };
