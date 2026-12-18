import { z } from "zod";

import { discoveryColumns } from "@/lib/architecture/discovery-columns";
const counts = z.record(z.string(), z.number());
const scope = z.object({
  runtime: z.uuid().optional(),
  transition: z
    .object({
      state: z.enum([
        "creating",
        "failed",
        "retiring",
        "remove_reader",
        "reader_present",
        "session_wait",
        "verified",
      ]),
      stack: z
        .string()
        .regex(/^OstyaDiscoveryReader-[a-f0-9]{32}$/)
        .optional(),
      after: z.iso.datetime({ offset: true }).optional(),
    })
    .optional(),
  handoff: z.enum(["required", "returned"]).optional(),
  timer: z.boolean().optional(),
  runtime_state: z.enum(["ready", "offline", "expired"]).optional(),
  runtime_expires: z.string().optional(),
  can_revisit: z.boolean().optional(),
  setup: z
    .enum(["approved", "revoking", "revoked", "historical", "unavailable"])
    .optional(),
  kind: z.enum(["s3", "logs", "supabase"]),
  name: z.string(),
  region: z.string(),
  account: z.string(),
  processing: z.string(),
  label: z.string(),
  digest: z.string(),
  customer: z.string(),
  selection: z.string(),
  definition: z.string(),
  revision: z.union([z.string(), z.number()]),
});
const run = z.object({
  detector_labels: z.record(z.string(), z.string()).optional(),
  id: z.uuid(),
  revision: z.number().nullable(),
  stale: z.boolean(),
  intent: z.string(),
  state: z.string(),
  coverage: z.string(),
  at: z.string(),
  finished: z.string().nullable(),
  context: z
    .object({
      owner: z.string(),
      application: z.string(),
      exposure: z.string(),
      association: z.string(),
      scan: z.string().optional(),
      node: z.string().optional(),
      design: z.string().optional(),
      start: z.number().optional(),
      end: z.number().optional(),
      posture: z
        .object({
          check: z.string(),
          at: z.string(),
          status: z.string(),
          finding: z.string(),
        })
        .optional(),
    })
    .passthrough(),
  summary: z
    .object({
      usage: counts.optional(),
      selected: z.number().optional(),
      outcomes: counts.optional(),
      bytes: z.number().optional(),
      matches: counts.optional(),
      columns: discoveryColumns.optional(),
      reason: z.string().optional(),
      enumerated: z.boolean().optional(),
      limitations: z.array(z.string()).optional(),
      checks: z.record(z.string(), z.string()).optional(),
    })
    .passthrough(),
});
const issue = z.object({
  id: z.uuid(),
  entity: z.string(),
  owner: z.string(),
  status: z.string(),
  expires: z.string().nullable(),
  first: z.string(),
  last: z.string(),
  run,
  rule: z.string(),
  history: z.array(
    z
      .object({
        action: z.string(),
        at: z.string(),
        actor: z.string(),
        reason: z.string().optional(),
      })
      .passthrough(),
  ),
});
const policy = z
  .object({
    id: z.uuid(),
    revision: z.number(),
    at: z.string(),
    rule: z.string(),
    detector_labels: z.record(z.string(), z.string()).optional(),
    profile: z.string(),
    parser: z.string(),
    frequency: z.number(),
    seconds: z.number(),
    units: z.number(),
    bytes: z.number(),
    mode: z.string(),
    hours: z.number(),
  })
  .passthrough();
export const source = z.object({
  id: z.uuid(),
  attributes: z.object({
    scope,
    enabled: z.boolean(),
    validated: z.boolean(),
    overview: z.object({
      asset: z.uuid(),
      provider: z.uuid(),
      alias: z.string().nullable(),
      scheduled: z.string().nullable(),
      schedule: z
        .object({
          recent: z.array(
            z.object({
              at: z.string(),
              revision: z.number(),
              outcome: z.string(),
            }),
          ),
          id: z.uuid().optional(),
          paused: z.boolean().optional(),
          next: z.string().nullable().optional(),
          frequency: z.number().optional(),
          revision: z.number().optional(),
          units: z.number().optional(),
          bytes: z.number().optional(),
          seconds: z.number().optional(),
          rule: z.string().optional(),
          mode: z.string().optional(),
          hours: z.number().optional(),
        })
        .optional(),
      latest: run.nullable(),
      runs: z.array(run),
      policies: z.array(policy),
      issues: z.array(issue),
      truncated: z.boolean(),
    }),
  }),
});
export type Source = z.infer<typeof source>;
export type Issue = z.infer<typeof issue>;
export type Run = z.infer<typeof run>;
