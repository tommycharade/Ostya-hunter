import {
  Database,
  Table2,
  Triangle,
  DatabaseZap,
  Share2,
  Maximize2,
  Minus,
  Plus,
  ArrowRight,
  ArrowDown,
  GalleryHorizontal,
} from "lucide-react";
import { useRef, useState } from "react";

import type { CanvasResource, WorkloadCanvasPayload } from "./protocol";
import {
  ArchitectureImage,
  DiagramCanvasStage,
  DiagramCanvasViewport,
  type RenderedDiagram,
} from "./upstream/src/components/architecture-image";
import { ArchitectureMinimap } from "./upstream/src/components/architecture-minimap";
import {
  diagramEngineSource,
  diagramViewScales,
} from "./upstream/src/lib/diagram-display";
import { withCanvasTheme } from "./upstream/src/lib/diagram-theme";
import { workloadSource } from "./workload-source";

interface Props {
  payload: WorkloadCanvasPayload;
  inspect: (key: string | null) => void;
}

function ResourceBadges({
  item,
  scale,
}: {
  item: CanvasResource;
  scale: number;
}) {
  const { badge } = item;
  // The service button already announces the exact counts, categories and scope.
  return (
    <span
      aria-hidden="true"
      className="workload-signals"
      data-suggested={item.suggested}
      style={{ fontSize: 16 * scale }}
    >
      {(item.service === "supabase" || item.service === "vercel") && (
        <span className="workload-platform" data-provider={item.service}>
          {item.service === "vercel" ? (
            <Triangle fill="currentColor" />
          ) : item.kind === "table" ? (
            <Table2 />
          ) : (
            <Database />
          )}
        </span>
      )}
      {badge && (
        <span
          className="workload-count"
          data-severity={badge.severity}
          data-gap={badge.incomplete && badge.count > 0}
        >
          {badge.count > 99 ? "99+" : badge.count || "?"}
        </span>
      )}
      {item.data && (
        <span
          className="workload-store"
          data-matches={item.hasMatches}
          data-gap={Boolean(item.coverage)}
        >
          {item.hasMatches ? <DatabaseZap /> : <Database />}
        </span>
      )}
      {(item.group || item.shared) && (
        <span className="workload-membership">
          {item.group ? <Plus /> : <Share2 />}
        </span>
      )}
    </span>
  );
}

function DiagramKey({ nodes }: { nodes: CanvasResource[] }) {
  const dataGap = nodes.some((n) => n.coverage);
  const checksGap = nodes.some((n) => n.badge?.incomplete);
  return (
    <ul className="workload-key" aria-label="Diagram key">
      {nodes.some((n) => n.badge?.count) && (
        <li title="Colour indicates the highest severity on each resource">
          <b aria-hidden="true">#</b> Open findings
        </li>
      )}
      {nodes.some((n) => n.hasMatches) && (
        <li>
          <DatabaseZap aria-hidden="true" /> Data detected
        </li>
      )}
      {nodes.some((n) => n.data && !n.hasMatches && !n.coverage) && (
        <li>
          <Database aria-hidden="true" /> No matches in scope
        </li>
      )}
      {(dataGap || checksGap) && (
        <li>
          <b aria-hidden="true">?</b>
          {dataGap && checksGap
            ? "Coverage gap"
            : dataGap
              ? "Data gap"
              : "Checks incomplete"}
        </li>
      )}
      {nodes.some((n) => n.shared) && (
        <li>
          <Share2 aria-hidden="true" /> Shared
        </li>
      )}
      {nodes.some((n) => n.suggested) && (
        <li>
          <i aria-hidden="true" /> Suggested
        </li>
      )}
    </ul>
  );
}

export function WorkloadCanvas({ payload, inspect }: Props) {
  const [diagram, rendered] = useState<RenderedDiagram | null>(null);
  const [viewport, resize] = useState({ width: 0, height: 0 });
  const [canvas, setCanvas] = useState<HTMLDivElement | null>(null);
  const [vertical, orient] = useState<boolean | null>(null);
  const [spacious, space] = useState(false);
  const [zoom, setZoom] = useState<number | null>(null);
  const [map, showMap] = useState(false);
  const drag = useRef<{ x: number; y: number } | null>(null);
  // Ostya's automatic ELK layout is vertical. Honour the saved Architect direction.
  const down = vertical ?? payload.direction !== "LR";
  const source = diagramEngineSource(
    workloadSource(payload, down, spacious),
    "elk",
  );
  const active = diagram?.source === source ? diagram : null;
  const image = active
    ? withCanvasTheme(active, payload.dark ? "dark" : "light")
    : null;
  const fit = image ? diagramViewScales(image, viewport).overview : 1;
  const scale =
    zoom ?? Math.min(1.15, Math.max(payload.selected ? 0.82 : 0.72, fit));
  const services = payload.nodes.map((n, i) => ({
    id: "n" + i,
    name: n.caption + " " + n.name,
    instance:
      [n.security, n.data, n.coverage].filter(Boolean).join(" · ") ||
      n.region ||
      n.account,
  }));
  const selected =
    services[payload.nodes.findIndex((n) => n.key === payload.selected)]?.id;
  function measure(element: HTMLDivElement | null) {
    if (!element) return;
    setCanvas(element);
    const observer = new ResizeObserver(() => {
      const width = element.clientWidth,
        height = element.clientHeight;
      resize((old) =>
        old.width === width && old.height === height ? old : { width, height },
      );
    });
    observer.observe(element);
    return () => observer.disconnect();
  }
  function center() {
    if (!canvas || !image) return;
    const target = image.services.find((s) => s.id === selected);
    if (!target) return;
    canvas.scrollTo({
      left: (target.x + target.width / 2) * scale + 16 - viewport.width / 2,
      top: (target.y + target.height / 2) * scale + 16 - viewport.height / 2,
    });
  }
  return (
    <section
      className="workload-canvas"
      data-theme={payload.dark ? "dark" : "light"}
      aria-label="Ostya Architect"
    >
      <div className="workload-controls">
        <strong>ELK Layered</strong>
        <DiagramKey nodes={payload.nodes} />
        <div>
          <button
            type="button"
            aria-label={down ? "Use horizontal layout" : "Use vertical layout"}
            title={down ? "Horizontal layout" : "Vertical layout"}
            onClick={() => {
              orient(!down);
              setZoom(null);
            }}
          >
            {down ? <ArrowRight /> : <ArrowDown />}
          </button>
          <button
            type="button"
            aria-label="Spacious layout"
            title="Spacious layout"
            aria-pressed={spacious}
            onClick={() => {
              space(!spacious);
              setZoom(null);
            }}
          >
            <GalleryHorizontal />
          </button>
          <button
            type="button"
            aria-label="Zoom out"
            title="Zoom out"
            onClick={() => setZoom(Math.max(0.05, scale / 1.2))}
          >
            <Minus />
          </button>
          <span>{Math.round(scale * 100)}%</span>
          <button
            type="button"
            aria-label="Zoom in"
            title="Zoom in"
            onClick={() => setZoom(Math.min(3, scale * 1.2))}
          >
            <Plus />
          </button>
          <button
            type="button"
            aria-label="Fit diagram"
            title="Fit diagram"
            onClick={() => setZoom(fit)}
          >
            <Maximize2 />
          </button>
        </div>
      </div>
      <DiagramCanvasViewport
        ref={measure}
        onKeyDown={(e) => {
          if (e.key === "Escape") inspect(null);
        }}
        onPointerDown={(e) => {
          if (
            e.button !== 0 ||
            e.pointerType !== "mouse" ||
            (e.target as Element).closest("button")
          )
            return;
          drag.current = {
            x: e.clientX + e.currentTarget.scrollLeft,
            y: e.clientY + e.currentTarget.scrollTop,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
          e.currentTarget.dataset.panning = "true";
        }}
        onPointerMove={(e) => {
          if (drag.current)
            e.currentTarget.scrollTo(
              drag.current.x - e.clientX,
              drag.current.y - e.clientY,
            );
        }}
        onLostPointerCapture={(e) => {
          drag.current = null;
          delete e.currentTarget.dataset.panning;
        }}
      >
        <DiagramCanvasStage artwork={image} scale={scale}>
          {viewport.width > 0 && (
            <ArchitectureImage
              sources={[source]}
              viewport={viewport}
              name={payload.title}
              services={services}
              displayed={image}
              onRendered={rendered}
              scale={scale}
              onLayout={center}
              selectedService={selected}
              onSelectService={(id) =>
                inspect(payload.nodes[Number(id.slice(1))].key)
              }
              serviceContent={(id) => {
                const item = payload.nodes[Number(id.slice(1))];
                return item ? (
                  <ResourceBadges item={item} scale={scale} />
                ) : null;
              }}
            />
          )}
        </DiagramCanvasStage>
      </DiagramCanvasViewport>
      {image && canvas && viewport.width >= 560 && fit < scale - 0.02 && (
        <ArchitectureMinimap
          diagram={image}
          canvas={canvas}
          open={map}
          onOpenChange={showMap}
        />
      )}
    </section>
  );
}
