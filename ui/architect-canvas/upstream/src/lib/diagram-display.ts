import { clarityPenalty } from "./diagram-clarity";
import type { DiagramClarity } from "./diagram-clarity";

export type DiagramDisplay = {
  layout: "automatic" | "horizontal" | "vertical";
  spacing: "automatic" | "compact" | "spacious";
  view: "overview" | "readable";
  engine?: "ostya" | "elk";
  theme?: "light" | "dark";
};

export const defaultDiagramDisplay = {
  layout: "automatic",
  spacing: "automatic",
  view: "overview",
  engine: "elk",
} as const satisfies DiagramDisplay;

export function resolveDiagramEngine(display: Pick<DiagramDisplay, "engine">) {
  return display.engine ?? defaultDiagramDisplay.engine;
}

export const diagramDisplayStorageKey = "ostya.diagram-display.v2";

// One-time upgrade: existing projects adopt automatic presentation while the
// reading mode survives. Subsequent overrides are saved under the new key.
export function migrateDiagramDisplay(legacy: unknown): DiagramDisplay {
  return {
    ...defaultDiagramDisplay,
    view: validDiagramDisplay(legacy) ? legacy.view : defaultDiagramDisplay.view,
    engine: validDiagramDisplay(legacy) ? resolveDiagramEngine(legacy) : defaultDiagramDisplay.engine,
  };
}

export function validDiagramDisplay(value: unknown): value is DiagramDisplay {
  if (!value || typeof value !== "object") return false;
  const display = value as Record<string, unknown>;
  return (
    (display.engine === undefined || display.engine === "ostya" || display.engine === "elk") &&
    (display.theme === undefined || display.theme === "light" || display.theme === "dark") &&
    typeof display.layout === "string" &&
    ["automatic", "horizontal", "vertical"].includes(display.layout) &&
    typeof display.spacing === "string" &&
    ["automatic", "compact", "spacious"].includes(display.spacing) &&
    typeof display.view === "string" &&
    ["overview", "readable"].includes(display.view)
  );
}

// Keep cached geometry and saved edit bases distinct for the same canonical diagram.
export const elkSourcePrefix = "elk-layered:";
export function diagramEngineSource(source: string, engine: DiagramDisplay["engine"]) {
  return engine === "elk" ? elkSourcePrefix + source : source;
}

// Only controller-owned presentation settings enter Mermaid configuration.
// The graph, service labels and connections are passed through unchanged.
export function withDiagramSpacing(source: string, spacing: Exclude<DiagramDisplay["spacing"], "automatic">, engine: DiagramDisplay["engine"] = "ostya") {
  const [nodeSpacing, rankSpacing] = spacing === "spacious" ? [70, 64] : [30, 26];
  // Keep crossings as plain segments so every visible line remains editable.
  const layout = engine === "elk" ? "elk\n  elk:\n    mergeEdges: false\n    lineHops: false\n    nodePlacementStrategy: BRANDES_KOEPF" : "dagre";
  const padding = engine === "elk" ? "\n    padding: " + (spacing === "spacious" ? 30 : 12) : "";
  return `---\nconfig:\n  layout: ${layout}\n  flowchart:${padding}\n    nodeSpacing: ${nodeSpacing}\n    rankSpacing: ${rankSpacing}\n---\n${source}`;
}

export function diagramDisplayVariants(display: Pick<DiagramDisplay, "layout" | "spacing">) {
  const directions: ("LR" | "TB")[] = display.layout === "automatic"
    ? ["LR", "TB"] : [display.layout === "horizontal" ? "LR" : "TB"];
  const spacings: ("compact" | "spacious")[] = display.spacing === "automatic"
    ? ["compact", "spacious"] : [display.spacing];
  return directions.flatMap(direction => spacings.map(spacing => ({ direction, spacing })));
}

export function diagramViewScales(
  diagram: { width: number; height: number; minimumReadableScale?: number },
  viewport: { width: number; height: number },
) {
  const widthScale = Math.max(1, viewport.width - 32) / diagram.width;
  const heightScale = Math.max(1, viewport.height - 32) / diagram.height;
  return {
    overview: Math.min(widthScale, heightScale, 1.5),
    // Native artwork may use smaller captions than the standard Mermaid text.
    readable: Math.max(diagram.minimumReadableScale ?? 0.9, Math.min(1.25, widthScale)),
  };
}

// Both orientations use the same label font. The largest whole-diagram fit
// gives the label-size benefit. Geometry penalties balance that against actual
// collisions and screen-space gaps. Equal scores retain deterministic order.
export function mostReadableDiagram<T extends { width: number; height: number; clarity?: DiagramClarity }>(
  diagrams: readonly T[],
  viewport: { width: number; height: number },
): T | undefined {
  let best: T | undefined;
  let bestScale = -Infinity;
  for (const diagram of diagrams) {
    if (!Number.isFinite(diagram.width) || !Number.isFinite(diagram.height) || diagram.width <= 0 || diagram.height <= 0) continue;
    const fit = Math.min(
      Math.max(1, viewport.width - 32) / diagram.width,
      Math.max(1, viewport.height - 32) / diagram.height,
    );
    const score = fit / clarityPenalty(diagram.clarity, fit);
    if (score > bestScale) {
      best = diagram;
      bestScale = score;
    }
  }
  return best;
}

// A failed alternative must not hide a working layout. The renderer caches by
// source; resizing only scores these results and never starts another render.
export async function renderDiagramCandidates<T>(
  sources: readonly string[],
  render: (source: string) => Promise<T>,
): Promise<T[]> {
  const results = await Promise.allSettled(Array.from(new Set(sources)).map(render));
  const diagrams = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
  if (!diagrams.length) throw new Error("No diagram layout could be rendered.");
  return diagrams;
}
