import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { ChevronDown, Map } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { RenderedDiagram } from "@/components/architecture-image";

type Geometry = {
  worldWidth: number;
  worldHeight: number;
  left: number;
  top: number;
  width: number;
  height: number;
  imageLeft: number;
  imageTop: number;
  imageWidth: number;
  imageHeight: number;
};

export function ArchitectureMinimap({
  diagram,
  canvas,
  open,
  onOpenChange,
}: {
  diagram: RenderedDiagram;
  canvas: HTMLDivElement;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [geometry, setGeometry] = useState<Geometry | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const mapButtonRef = useRef<HTMLButtonElement>(null);
  const showButtonRef = useRef<HTMLButtonElement>(null);
  const drag = useRef<{
    button: HTMLButtonElement;
    pointerId: number;
    x: number;
    y: number;
  } | null>(null);
  const stopDragging = useCallback(() => {
    const active = drag.current;
    if (!active) return;
    drag.current = null;
    delete active.button.dataset.panning;
    if (active.button.hasPointerCapture(active.pointerId))
      active.button.releasePointerCapture(active.pointerId);
  }, []);

  useEffect(() => {
    if (!open) return;
    let frame: number | null = null;
    const measure = () => {
      frame = null;
      const image = canvas.querySelector<HTMLImageElement>(
        ".architecture-image",
      );
      if (!image || !canvas.clientWidth || !canvas.clientHeight) return;
      const viewport = canvas.getBoundingClientRect();
      const bounds = image.getBoundingClientRect();
      const next: Geometry = {
        worldWidth: canvas.scrollWidth,
        worldHeight: canvas.scrollHeight,
        left: canvas.scrollLeft,
        top: canvas.scrollTop,
        width: canvas.clientWidth,
        height: canvas.clientHeight,
        imageLeft:
          bounds.left - viewport.left - canvas.clientLeft + canvas.scrollLeft,
        imageTop:
          bounds.top - viewport.top - canvas.clientTop + canvas.scrollTop,
        imageWidth: bounds.width,
        imageHeight: bounds.height,
      };
      setGeometry((previous) =>
        previous &&
        (Object.keys(next) as (keyof Geometry)[]).every(
          (key) => next[key] === previous[key],
        )
          ? previous
          : next,
      );
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(measure);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(canvas);
    const image = canvas.querySelector<HTMLImageElement>(".architecture-image");
    if (image) {
      observer.observe(image);
      image.addEventListener("load", schedule);
    }
    const stage = canvas.querySelector(".diagram-stage");
    if (stage) observer.observe(stage);
    canvas.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("blur", stopDragging);
    schedule();
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      observer.disconnect();
      canvas.removeEventListener("scroll", schedule);
      image?.removeEventListener("load", schedule);
      window.removeEventListener("blur", stopDragging);
      stopDragging();
    };
  }, [canvas, diagram.url, open, stopDragging]);

  const worldPoint = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    const matrix = svg?.getScreenCTM();
    if (!svg || !matrix) return null;
    const point = svg.createSVGPoint();
    point.x = clientX;
    point.y = clientY;
    return point.matrixTransform(matrix.inverse());
  };
  const startDragging = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    const point = worldPoint(event.clientX, event.clientY);
    if (!point) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    const inside =
      point.x >= canvas.scrollLeft &&
      point.x <= canvas.scrollLeft + canvas.clientWidth &&
      point.y >= canvas.scrollTop &&
      point.y <= canvas.scrollTop + canvas.clientHeight;
    const x = inside ? point.x - canvas.scrollLeft : canvas.clientWidth / 2;
    const y = inside ? point.y - canvas.scrollTop : canvas.clientHeight / 2;
    drag.current = {
      button: event.currentTarget,
      pointerId: event.pointerId,
      x,
      y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.dataset.panning = "true";
    canvas.scrollTo(point.x - x, point.y - y);
  };
  const moveDragging = (event: PointerEvent<HTMLButtonElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const point = worldPoint(event.clientX, event.clientY);
    if (!point) return;
    event.preventDefault();
    canvas.scrollTo(point.x - active.x, point.y - active.y);
  };
  const moveWithKeyboard = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = event.shiftKey ? 1 : 0.25;
    switch (event.key) {
      case "ArrowLeft":
        canvas.scrollBy(-canvas.clientWidth * step, 0);
        break;
      case "ArrowRight":
        canvas.scrollBy(canvas.clientWidth * step, 0);
        break;
      case "ArrowUp":
        canvas.scrollBy(0, -canvas.clientHeight * step);
        break;
      case "ArrowDown":
        canvas.scrollBy(0, canvas.clientHeight * step);
        break;
      case "Home":
        canvas.scrollTo(0, 0);
        break;
      case "End":
        canvas.scrollTo(canvas.scrollWidth, canvas.scrollHeight);
        break;
      case "Escape":
        stopDragging();
        return;
      default:
        return;
    }
    event.preventDefault();
  };

  if (!open)
    return (
      <Button
        className="minimap-show"
        variant="outline"
        size="sm"
        aria-label="Show minimap"
        ref={showButtonRef}
        onClick={() => {
          onOpenChange(true);
          requestAnimationFrame(() =>
            mapButtonRef.current?.focus({ preventScroll: true }),
          );
        }}
      >
        <Map data-icon="inline-start" aria-hidden="true" />
        <span className="minimap-control-label">Minimap</span>
      </Button>
    );
  if (!geometry) return null;
  return (
    <section
      className="architecture-minimap"
      aria-label="Architecture overview"
    >
      <div className="minimap-heading">
        <span>Minimap</span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Hide minimap"
          title="Hide minimap"
          onClick={() => {
            stopDragging();
            onOpenChange(false);
            requestAnimationFrame(() =>
              showButtonRef.current?.focus({ preventScroll: true }),
            );
          }}
        >
          <ChevronDown aria-hidden="true" />
        </Button>
      </div>
      <button
        type="button"
        ref={mapButtonRef}
        className="minimap-map"
        aria-label="Navigate architecture minimap"
        aria-describedby="minimap-instructions"
        title="Click to jump. Drag the viewport to move. Arrow keys also navigate."
        onPointerDown={startDragging}
        onPointerMove={moveDragging}
        onPointerUp={stopDragging}
        onPointerCancel={stopDragging}
        onLostPointerCapture={stopDragging}
        onKeyDown={moveWithKeyboard}
        onClick={(event) => {
          if (event.detail === 0)
            canvas.scrollTo(
              (canvas.scrollWidth - canvas.clientWidth) / 2,
              (canvas.scrollHeight - canvas.clientHeight) / 2,
            );
        }}
      >
        <svg
          ref={svgRef}
          viewBox={`0 0 ${geometry.worldWidth} ${geometry.worldHeight}`}
          preserveAspectRatio="xMidYMid meet"
          aria-hidden="true"
          focusable="false"
        >
          <rect
            width={geometry.worldWidth}
            height={geometry.worldHeight}
            fill="#fafbfe"
          />
          <image
            href={diagram.url}
            x={geometry.imageLeft}
            y={geometry.imageTop}
            width={geometry.imageWidth}
            height={geometry.imageHeight}
            preserveAspectRatio="none"
          />
          <rect
            className="minimap-viewport"
            x={geometry.left}
            y={geometry.top}
            width={geometry.width}
            height={geometry.height}
            fill="#7560cf18"
            stroke="#7560cf"
            strokeWidth={1.5}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      </button>
      <p id="minimap-instructions" className="sr-only">
        The outlined rectangle shows the visible canvas. Click elsewhere to
        jump, or drag the rectangle to pan. Arrow keys move the viewport; Home
        and End jump to the corners. Enter centres the view.
      </p>
    </section>
  );
}
