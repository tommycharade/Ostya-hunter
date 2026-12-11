import { elkSourcePrefix } from "./diagram-display";
import { measureDiagramClarity } from "./diagram-clarity";
import { readableDiagramSvg } from "./diagram-label-text";
import { mermaidLayoutManifest, withLayoutArtwork } from "./diagram-layout-renderer.ts";
import type { LayoutArtwork } from "./diagram-layout-renderer.ts";
import { awsLayoutManifest, renderAwsTopology, renderElkAwsTopology } from "./aws-topology-renderer.ts";
import type { DiagramClarity, LabelBounds, ConnectionPath } from "./diagram-clarity";

export type RenderedDiagram = {
  svg: string;
  layout?: LayoutArtwork;
  source: string;
  url: string;
  width: number;
  height: number;
  readingOrigin?: { x: number; y: number };
  minimumReadableScale?: number;
  clarity: DiagramClarity;
  services: {
    id: string;
    x: number;
    y: number;
    width: number;
    height: number;
  }[];
  connections?:{id:string;points:{x:number;y:number}[]}[];
};
const cache = new Map<string, Promise<RenderedDiagram>>();
let renderId = 0;

// Measure the rendered SVG itself so hit areas follow Mermaid's layout at every zoom.
// The original SVG remains an image, with strict Mermaid security and unchanged exports.
function measureDiagram(svg: string, width: number, height: number) {
  const documentSvg = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = document.importNode(
    documentSvg.documentElement,
    true,
  ) as unknown as SVGSVGElement;
  const container = document.createElement("div");
  container.style.cssText =
    "position:fixed;left:-100000px;top:0;visibility:hidden;pointer-events:none";
  container.setAttribute("aria-hidden", "true");
  root.setAttribute("width", String(width));
  root.setAttribute("height", String(height));
  container.append(root);
  document.body.append(container);
  try {
    const origin = root.viewBox.baseVal;
    const rootMatrix = root.getCTM();
    if (!rootMatrix) throw new Error("Diagram geometry unavailable");
    const services = [...root.querySelectorAll<SVGGElement>("g.image-shape, g.node")].flatMap((node) => {
      const raw = node.id.match(/-flowchart-([a-z][a-z0-9_]*)-\d+$/)?.[1];
      const id = raw?.startsWith("n_") ? raw.slice(2) : raw;
      if (!id) return [];
      const matrix = node?.getCTM();
      if (!node || !matrix) return [];
      const bounds = node.getBBox();
      const relative = rootMatrix.inverse().multiply(matrix);
      const corners = [
        new DOMPoint(bounds.x, bounds.y),
        new DOMPoint(bounds.x + bounds.width, bounds.y + bounds.height),
      ].map((p) => p.matrixTransform(relative));
      return [
        {
          id,
          x: corners[0].x - origin.x - 5,
          y: corners[0].y - origin.y - 5,
          width: corners[1].x - corners[0].x + 10,
          height: corners[1].y - corners[0].y + 10,
        },
      ];
    });
    const labels: LabelBounds[] = [...root.querySelectorAll<SVGTextElement>("text")].flatMap((text) => {
      if (!text.textContent?.trim()) return [];
      const matrix = text.getCTM();
      if (!matrix) return [];
      const relative = rootMatrix.inverse().multiply(matrix);
      const bounds = text.getBBox();
      const points = [
        new DOMPoint(bounds.x, bounds.y), new DOMPoint(bounds.x + bounds.width, bounds.y),
        new DOMPoint(bounds.x, bounds.y + bounds.height), new DOMPoint(bounds.x + bounds.width, bounds.y + bounds.height),
      ].map(point => point.matrixTransform(relative));
      const x = Math.min(...points.map(p => p.x)), y = Math.min(...points.map(p => p.y));
      return [{
        x, y,
        width: Math.max(...points.map(p => p.x)) - x,
        height: Math.max(...points.map(p => p.y)) - y,
        edgeId: text.closest("g.edgeLabel")?.querySelector("[data-id]")?.getAttribute("data-id") ?? undefined,
      }];
    }).filter(bounds => bounds.width > 0 && bounds.height > 0);
    const paths: ConnectionPath[] = [...root.querySelectorAll<SVGPathElement>("path.flowchart-link")].flatMap((path) => {
      const style = getComputedStyle(path);
      if (style.stroke === "none" || Number.parseFloat(style.strokeWidth) === 0 || Number(style.opacity) === 0) return [];
      const matrix = path.getCTM();
      const length = path.getTotalLength();
      if (!matrix || !Number.isFinite(length) || length <= 0) return [];
      const relative = rootMatrix.inverse().multiply(matrix);
      // Bound work for long connectors while following Mermaid's actual curves.
      const steps = Math.min(128, Math.max(2, Math.ceil(length / 8)));
      const points = Array.from({ length: steps + 1 }, (_, index) => {
        const p = path.getPointAtLength(length * index / steps).matrixTransform(relative);
        return { x: p.x, y: p.y };
      });
      return [{ id: path.getAttribute("data-id") || path.id, points }];
    });
    return { services, clarity: measureDiagramClarity(labels, paths),connections:paths.map(path=>({id:path.id,points:path.points.map(p=>({x:p.x-origin.x,y:p.y-origin.y}))})) };
  } finally {
    container.remove();
  }
}

export function renderDiagram(source: string) {
  if (!cache.has(source)) {
    const pending = Promise.resolve()
      .then(async () => {
        const useElk = source.startsWith(elkSourcePrefix);
        const input = useElk ? source.slice(elkSourcePrefix.length) : source;
        const topology = useElk && input.startsWith("aws-topology:")
          ? await renderElkAwsTopology(input, (await import("./elk-browser")).elk)
          : renderAwsTopology(input);
        if (topology) {
          const manifest=awsLayoutManifest(input);
          return manifest?withLayoutArtwork({...topology,source},manifest.identity,useElk ? {...manifest.variant,engine:"elk"} : manifest.variant,manifest.frames):{...topology,source};
        }
        const { default: mermaid } = await import("mermaid");
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          // Up to 48 bounded service images can be embedded in a workflow.
          maxTextSize: 1000000,
          theme: "base",
          look: "classic",
          fontFamily: "Arial, sans-serif",
          fontSize: 18,
          htmlLabels: false,
          flowchart: {
            htmlLabels: false,
            curve: "basis",
            padding: 12,
            wrappingWidth: 180,
            nodeSpacing: 30,
            rankSpacing: 26,
            useMaxWidth: false,
          },
          themeVariables: {
            ...(input.startsWith("sequenceDiagram") ? {
              actorBkg: "#eef3ff", actorBorder: "#8194be", actorTextColor: "#172b50",
              actorLineColor: "#a1aec0", signalColor: "#263b62", signalTextColor: "#172b50",
            } : {}),
            lineColor: "#a1aec0",
            fontFamily: "Arial, sans-serif",
            fontSize: "18px",
            clusterBkg: "#ffffff",
            clusterBorder: "#d9deea",
            edgeLabelBackground: "#ffffff",
          },
        });
        const rendered = await mermaid.render(
          `ostya-diagram-${++renderId}`,
          input,
        );
        const svg = readableDiagramSvg(rendered.svg, input);
        const viewBox = new DOMParser()
          .parseFromString(svg, "image/svg+xml")
          .documentElement.getAttribute("viewBox")
          ?.split(/\s+/)
          .map(Number);
        const width = viewBox?.[2] || 700;
        const height = viewBox?.[3] || 750;
        const measured = measureDiagram(svg, width, height);
        const manifest=mermaidLayoutManifest(input);
        const entryId = manifest?.identity.edges[0]?.from;
        const entry = measured.services.find(service => service.id === entryId) ?? measured.services[0];
        const diagram:RenderedDiagram = {
          svg,
          source,
          url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
          width,
          height,
          readingOrigin: entry && { x: entry.x + entry.width / 2, y: entry.y + entry.height / 2 },
          ...measured,
        };
        return manifest?withLayoutArtwork(diagram,manifest.identity,useElk ? {...manifest.variant,engine:"elk"} : manifest.variant,manifest.identity.frames):diagram;
      })
      .catch((error) => {
        cache.delete(source);
        throw error;
      });
    cache.set(source, pending);
    if (cache.size > 40) cache.delete(cache.keys().next().value!);
  }
  return cache.get(source)!;
}
