import { z } from "zod";

export const METHODS = {
  pattern: "Identifier format",
  exact: "Exact word or phrase",
  dictionary: "Keyword list",
  prefix: "Starts with",
  suffix: "Ends with",
  regex: "Fixed-width regex",
} as const;

export const method = z.enum([
  "pattern",
  "exact",
  "dictionary",
  "prefix",
  "suffix",
  "regex",
]);
export const alphabet = z.enum(["digits", "letters", "alphanumeric"]);
const terms = z.array(z.string().trim().min(1).max(64)).max(16);
export const definition = z.strictObject({
  kind: method,
  value: z.string().max(2080),
  width: z.number().int().min(1).max(32).optional(),
  alphabet: alphabet.optional(),
  checksum: z.boolean().optional(),
  context: terms.optional(),
  exclude: terms.optional(),
});
export const preview = z.strictObject({
  definition,
  samples: z.array(z.string().min(1).max(512)).min(1).max(12),
});
export const publication = preview.extend({
  previous: z.uuid().optional(),
  name: z.string().trim().min(2).max(64),
  classification: z.string().trim().min(2).max(48),
  enabled: z.boolean(),
  confirm: z.literal(true),
});
export const detector = z.object({
  id: z.uuid(),
  family: z.uuid(),
  name: z.string(),
  classification: z.string(),
  enabled: z.boolean(),
  revision: z.number().int().positive(),
  definition: definition.optional(),
  at: z.iso.datetime({ offset: true }).optional(),
});
export type Detector = z.infer<typeof detector>;
export type Definition = z.infer<typeof definition>;
export type Method = z.infer<typeof method>;
export type Preview = z.infer<typeof preview>;
export type Publication = z.infer<typeof publication>;
export const draftPrompt = z.string().trim().min(4).max(360);
export const draft = preview.refine(
  ({ definition: d }) =>
    d.kind !== "regex" &&
    (d.kind !== "pattern" ||
      (d.width !== undefined && d.alphabet !== undefined)),
);
export const testResult = z.object({
  counts: z.array(z.number().int().nonnegative()).max(12),
  spans: z
    .array(
      z
        .array(
          z.tuple([
            z.number().int().nonnegative(),
            z.number().int().positive(),
          ]),
        )
        .max(256),
    )
    .max(12),
});
export type TestResult = z.infer<typeof testResult>;
export interface Editor {
  suggest: (description: string) => Promise<Preview | null>;
  test: (input: Preview) => Promise<TestResult | null>;
  publish: (input: Publication) => Promise<Detector | null>;
}

export function latest(items: Detector[]) {
  const byFamily = new Map<string, Detector>();
  for (const item of items) {
    if (item.revision > (byFamily.get(item.family)?.revision ?? 0))
      byFamily.set(item.family, item);
  }
  return Array.from(byFamily.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
}
