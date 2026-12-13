import { z } from "zod";

export const inventoryPage = z.object({
  data: z.array(
    z.object({
      id: z.uuid(),
      attributes: z.object({
        name: z.string(),
        kind: z.enum(["s3", "logs"]),
        region: z.string(),
        account: z.string(),
        registered: z.boolean(),
        reason: z.string(),
        observed: z.string().nullable(),
      }),
    }),
  ),
  meta: z.object({ next: z.boolean() }),
});
export const selection = z.strictObject({
  asset: z.uuid(),
  mode: z.enum(["prefix", "version", "logs"]),
  selector: z.string().max(1024),
  version: z.string().max(256),
  kms: z.string().max(160),
});
export const approval = z.strictObject({
  ticket: z.string().max(8192),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  consent: z.literal(true),
});
export const review = z.object({
  ticket: z.string(),
  digest: z.string(),
  template: z.string(),
  name: z.string(),
  region: z.string(),
  account: z.string(),
  processing: z.string(),
  revision: z.number(),
  hold: z.boolean(),
  retention: z.number().nullable(),
  expires: z.string(),
});
export type ChoiceOfScope = z.infer<typeof selection>;
export type InventoryPage = z.infer<typeof inventoryPage>;
export type Candidate = InventoryPage["data"][number];
export type Review = z.infer<typeof review>;
export interface SetupActions {
  begin: (source: string, runtime: string) => Promise<ConsoleReview | null>;
  finish: (
    source: string,
    runtime: string,
    ticket: string,
    role: string,
  ) => Promise<boolean>;
  revisit: (
    source: string,
  ) => Promise<{ digest: string; template: string } | null>;
  list: (query: string, page: number) => Promise<InventoryPage | null>;
  prepare: (value: ChoiceOfScope) => Promise<Review | null>;
  approve: (value: z.infer<typeof approval>) => Promise<boolean>;
  disconnect: (source: string) => Promise<boolean>;
}

export const consoleReview = z.object({
  source: z.uuid(),
  runtime: z.uuid(),
  account: z.string().regex(/^\d{12}$/),
  region: z.literal("eu-west-2"),
  stack: z.string().regex(/^OstyaDiscoveryReader-[a-f0-9]{32}$/),
  ticket: z.string().min(1).max(4096),
  template: z.string().min(1).max(1048576),
  expires: z.iso.datetime({ offset: true }),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
});
export type ConsoleReview = z.infer<typeof consoleReview>;
