import {
  Maximize2,
  Minus,
  Plus,
  ArrowRight,
  ArrowDown,
  GalleryHorizontal,
} from "lucide-react";
import { useRef, useState } from "react";

import type { WorkloadCanvasPayload } from "./protocol";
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

export function WorkloadCanvas({ payload, inspect }: Props) {
  const [diagram, rendered] = useState<RenderedDiagram | null>(null);
  const [viewport, resize] = useState({ width: 0, height: 0 });
  const [canvas, setCanvas] = useState<HTMLDivElement | null>(null);
  const [vertical, orient] = useState<boolean | null>(null);
  const [spacious, space] = useState(false);
  const [zoom, setZoom] = useState<number | null>(null);
  const [map, showMap] = useState(false);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const down = vertical ?? (viewport.width < 560 || payload.direction === "TB");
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
                if (!item) return null;
                return (
                  <span
                    aria-hidden="true"
                    className="workload-signals"
                    data-suggested={item.suggested}
                    data-group={item.group}
                    style={{ fontSize: 13 * scale }}
                  >
                    <span>{item.caption}</span>
                    {item.security && (
                      <span data-alert={item.alert}>{item.security}</span>
                    )}
                    {item.data && (
                      <span className="workload-data">{item.data}</span>
                    )}
                    {item.coverage && <span>{item.coverage}</span>}
                  </span>
                );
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
