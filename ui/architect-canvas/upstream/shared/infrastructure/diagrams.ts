import { z } from "zod";
import { AWS_ICON_KEYS } from "./aws-services.ts";
import { AZURE_ICON_KEYS } from "./azure-services.ts";
import type { CloudProvider } from "./cloud-provider.ts";
export const iconProvider = (icon: string): CloudProvider =>
  icon.startsWith("azure-") ? "azure" : "aws";

const id = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
const label = z.string().trim().min(1).max(100);
export const diagramSchema = z
  .object({
    id,
    title: label,
    description: z.string().trim().min(1).max(600),
    direction: z.enum(["LR", "TB"]),
    groups: z.array(z.object({ id, label }).strict()).max(6),
    nodes: z
      .array(
        z
          .object({
            id,
            label,
            icon: z.enum([...AWS_ICON_KEYS, ...AZURE_ICON_KEYS]).nullable(),
            group: id.nullable(),
          })
          .strict(),
      )
      .min(2)
      .max(20),
    edges: z
      .array(
        z
          .object({ from: id, to: id, label: z.string().trim().max(100) })
          .strict(),
      )
      .min(1)
      .max(30),
  })
  .strict()
  .superRefine((d, ctx) => {
    const nodes = new Set(d.nodes.map((n) => n.id));
    const groups = new Set(d.groups.map((g) => g.id));
    if (nodes.size !== d.nodes.length || groups.size !== d.groups.length)
      ctx.addIssue({ code: "custom", message: "Diagram IDs must be unique." });
    if (
      d.edges.some((e) => !nodes.has(e.from) || !nodes.has(e.to)) ||
      d.nodes.some((n) => n.group && !groups.has(n.group))
    )
      ctx.addIssue({
        code: "custom",
        message: "Diagram references an unknown node or group.",
      });
  });
export const diagramsSchema = z
  .array(diagramSchema)
  .min(2)
  .max(6)
  .refine(
    (ds) => new Set(ds.map((d) => d.id)).size === ds.length,
    "Diagram view IDs must be unique.",
  );
// The architect's structured AWS view keeps a larger inventory than the legacy
// Gravity diagram contract. Both use the same ID and endpoint checks.
export const architectureGraphSchema = diagramSchema.safeExtend({
  nodes: z.array(diagramSchema.shape.nodes.element).min(2).max(48),
  edges: z.array(diagramSchema.shape.edges.element).min(1).max(96),
});
export type ArchitectureDiagram = z.infer<typeof architectureGraphSchema> & {
  mermaid?: string;
};
// Only this compiler emits Mermaid. Model-provided labels cannot inject syntax, URLs or directives.
const quote = (s: string) =>
  s
    .replace(/\s+/g, " ")
    .replace(/[^\p{L}\p{N} ._-]/gu, (c) => `#${c.codePointAt(0)};`);
export function compileMermaid(diagram: ArchitectureDiagram): string {
  const { mermaid: _source, ...spec } = diagram;
  const d = architectureGraphSchema.parse(spec);
  const node = (n: (typeof d.nodes)[number]) =>
    n.icon
      ? `  n_${n.id}@{ icon: "${iconProvider(n.icon)}:${n.icon}", label: "${quote(n.label)}", pos: "b", h: 64 }`
      : `  n_${n.id}["${quote(n.label)}"]`;
  return (
    [
      `flowchart ${d.direction}`,
      ...d.nodes.filter((n) => !n.group).map(node),
      ...d.groups.flatMap((g) => [
        `  subgraph g_${g.id}["${quote(g.label)}"]`,
        ...d.nodes.filter((n) => n.group === g.id).map(node),
        "  end",
      ]),
      ...d.edges.map(
        (e) =>
          `  n_${e.from} -->${e.label ? `|"${quote(e.label)}"|` : ""} n_${e.to}`,
      ),
    ].join("\n") + "\n"
  );
}
