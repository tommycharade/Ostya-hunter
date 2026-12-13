import { z } from "zod";

export const agentNames = {
  architecture_threat_modeller: "Threat Modeller",
  remediation_engineer: "Remediation Engineer",
  cloud_cost_analyst: "Cloud Cost Analyst",
} as const;
export type PolicyAgent = keyof typeof agentNames;
export const ruleSchema = z
  .object({
    enabled: z.boolean(),
    monthly_limit: z.number().int().min(0).max(10000),
    read_roles: z.array(z.uuid()),
    run_roles: z.array(z.uuid()),
    download_roles: z.array(z.uuid()),
  })
  .strict();
export const settingsSchema = z.object({
  roles: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      manage_scans: z.boolean(),
      manage_billing: z.boolean(),
    }),
  ),
  lifecycle: z.string(),
  monthly_used: z.number(),
  monthly_ceiling: z.number(),
  rules: z.record(z.string(), ruleSchema),
  used: z.record(z.string(), z.number()),
});
export type Rule = z.infer<typeof ruleSchema>;
export type Settings = z.infer<typeof settingsSchema>;
export type Save = (agent: PolicyAgent, rule: Rule) => Promise<boolean>;
