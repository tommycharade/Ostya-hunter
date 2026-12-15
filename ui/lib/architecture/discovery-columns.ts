import { z } from "zod";

export const discoveryColumns = z.record(
  z.string(),
  z.object({
    inspected: z.number().int().nonnegative(),
    matched: z.number().int().nonnegative(),
    matches: z.record(z.string(), z.number().int().nonnegative()),
  }),
);
export type DiscoveryColumns = z.infer<typeof discoveryColumns>;
