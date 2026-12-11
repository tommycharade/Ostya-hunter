"use client";

import { Download, Minus, Plus, RotateCcw } from "lucide-react";
import { type KeyboardEvent, useId, useRef, useState } from "react";

import { Button } from "@/components/shadcn";
import type { buildCanvasLayout } from "@/lib/architecture/canvas-layout";
import { resourceLabel } from "@/lib/architecture/workloads";

import { RelationshipDetails } from "./relationship-details";

type Layout = ReturnType<typeof buildCanvasLayout>;
type Selection = { type: "resource" | "relationship"; id: string };

const frameColors = ["#f5faf9", "#eaf5f2", "#f7f9fa", "#f1f6fa"];

const edgeColors = {
  request: "#196954",
  event: "#455ba4",
  failure: "#9b4823",
  placement: "#5b6672",
  configuration: "#5b6672",
  observed: "#196954",
} as const;

function activate(event: KeyboardEvent<SVGGElement>, select: () => void) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    select();
  }
}

export function EvidenceCanvas({
  layout,
  title,
  scan,
  version,
  account,
  sourceLabels,
}: {
  layout: Layout;
  title: string;
  scan: string;
  version: string;
  account: string;
  sourceLabels: Record<string, string>;
}) {
  const [selected, setSelected] = useState<Selection | null>(null);
  const [zoom, setZoom] = useState<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const id = useId().replace(/:/g, "");
  const width = Math.max(layout.width, 630);

  const inspectedNode =
    selected?.type === "resource"
      ? layout.resources.find((node) => node.resource.id === selected.id)
          ?.resource
      : undefined;
  const inspectedEdge =
    selected?.type === "relationship"
      ? layout.relationships.find((link) => link.evidence.id === selected.id)
      : undefined;
  const endpoint = (edgeId: string) =>
    layout.resources.find((node) => node.resource.id === edgeId)?.resource
      .nativeId;
  const references =
    inspectedNode?.evidence ?? inspectedEdge?.evidence.evidence ?? [];

  function downloadDiagram() {
    if (!svg.current) return;
    const exportSvg = svg.current.cloneNode(true) as SVGSVGElement;
    exportSvg.setAttribute("width", String(width));
    exportSvg.setAttribute("height", String(layout.height));
    exportSvg.removeAttribute("style");
    exportSvg.querySelectorAll("image").forEach((image) => {
      const source = image.getAttribute("href");
      const icon = layout.resources.find(
        (node) => node.icon?.source === source,
      )?.icon;
      if (icon) image.setAttribute("href", icon.embedded);
    });
    const body = new XMLSerializer().serializeToString(exportSvg);
    const url = URL.createObjectURL(
      new Blob([body], { type: "image/svg+xml;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `ostya-${scan.slice(0, 8)}-${version.slice(0, 8)}.svg`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="flex items-center gap-1"
          role="group"
          aria-label="Diagram zoom"
        >
          <Button
            variant="outline"
            size="icon"
            aria-label="Zoom out"
            onClick={() =>
              setZoom((value) => Math.max(0.5, (value ?? 1) - 0.25))
            }
            disabled={zoom !== null && zoom <= 0.5}
          >
            <Minus aria-hidden="true" />
          </Button>
          <output
            aria-label="Current zoom"
            className="min-w-10 text-center text-xs tabular-nums"
          >
            {zoom === null ? "Fit" : `${Math.round(zoom * 100)}%`}
          </output>
          <Button
            variant="outline"
            size="icon"
            aria-label="Zoom in"
            onClick={() => setZoom((value) => Math.min(2, (value ?? 1) + 0.25))}
            disabled={zoom !== null && zoom >= 2}
          >
            <Plus aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Fit diagram to view"
            onClick={() => setZoom(null)}
          >
            <RotateCcw aria-hidden="true" />
          </Button>
        </div>
        <Button variant="outline" onClick={downloadDiagram}>
          <Download aria-hidden="true" /> Export SVG
        </Button>
      </div>
      <div
        className="border-border-neutral-secondary bg-bg-neutral-secondary focus-visible:ring-button-primary max-h-[36rem] overflow-auto rounded-lg border focus-visible:ring-2"
        role="region"
        aria-label="Scrollable diagram"
        tabIndex={0}
      >
        <svg
          ref={svg}
          xmlns="http://www.w3.org/2000/svg"
          role="group"
          aria-labelledby={`${id}-title`}
          className="mx-auto block max-w-none"
          viewBox={`0 0 ${width} ${layout.height}`}
          width={width}
          height={layout.height}
          style={{
            width:
              zoom === null
                ? `min(100%, ${width}px)`
                : Math.round(width * zoom),
            height: "auto",
          }}
          fontFamily="system-ui, sans-serif"
        >
          <title id={`${id}-title`}>{title}</title>
          <desc>
            Ostya configuration evidence. Choose a resource or relationship to
            inspect its source.
          </desc>
          <rect width={width} height={layout.height} fill="#f8faf9" />
          <rect
            x={8}
            y={8}
            width={width - 16}
            height={layout.height - 44}
            rx={11}
            fill="none"
            stroke="#81918d"
          />
          <text x={17} y={23} fontSize={11} fontWeight={700} fill="#334a45">
            Account {account}
          </text>
          <defs>
            {Object.entries(edgeColors).map(([kind, color]) => (
              <marker
                key={kind}
                id={`${id}-arrow-${kind}`}
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="5"
                markerHeight="5"
                orient="auto"
              >
                <path d="M 0 0 L 10 5 L 0 10 Z" fill={color} />
              </marker>
            ))}
          </defs>
          {layout.boundaries.map((box) => (
            <g key={box.id}>
              <rect
                x={box.left}
                y={box.top - 5}
                width={box.width}
                height={box.height + 5}
                rx={8}
                fill={frameColors[box.layer]}
                stroke="#a3b7b0"
              />
              <text
                x={box.left + 8}
                y={box.top + 12}
                fontSize={11}
                fill="#334a45"
              >
                {box.label}
              </text>
            </g>
          ))}
          {layout.relationships.map((link) => {
            const edge = link.evidence;
            const color = edgeColors[edge.kind];
            const active = selected?.id === edge.id;
            const select = () =>
              setSelected({ type: "relationship", id: edge.id });
            return (
              <g
                key={edge.id}
                tabIndex={0}
                role="button"
                aria-label={`Inspect ${link.caption}`}
                aria-pressed={active}
                className="group cursor-pointer focus:outline-none"
                onClick={select}
                onKeyDown={(event) => activate(event, select)}
              >
                <polyline
                  points={link.points}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={13}
                />
                <polyline
                  points={link.points}
                  fill="none"
                  stroke={color}
                  strokeWidth={active ? 4 : 2}
                  strokeDasharray={link.primary ? undefined : "5 4"}
                  markerEnd={`url(#${id}-arrow-${edge.kind})`}
                  className="group-focus-visible:stroke-[4px]"
                />
                {link.primary && Number.isFinite(link.labelPoint.x) && (
                  <text
                    x={link.labelPoint.x}
                    y={link.labelPoint.y + 4}
                    fontSize={10}
                    fontWeight={600}
                    fill={color}
                    stroke="#f8faf9"
                    strokeWidth={4}
                    paintOrder="stroke"
                    textAnchor="middle"
                  >
                    {link.caption}
                  </text>
                )}
              </g>
            );
          })}
          {layout.resources.map((node) => {
            const name = resourceLabel(node.resource);
            const active = selected?.id === node.resource.id;
            const select = () =>
              setSelected({ type: "resource", id: node.resource.id });
            return (
              <g
                key={node.resource.id}
                tabIndex={0}
                role="button"
                aria-label={`Inspect ${name}`}
                aria-pressed={active}
                transform={`translate(${node.left} ${node.top})`}
                className="group cursor-pointer focus:outline-none"
                onClick={select}
                onKeyDown={(event) => activate(event, select)}
              >
                <title>{name}</title>
                <rect
                  width={node.width}
                  height={node.height}
                  rx={7}
                  fill={active ? "#e0f3ef" : "#ffffff"}
                  stroke="#496f63"
                  strokeWidth={active ? 3 : 1.2}
                  className="group-focus-visible:stroke-[3px]"
                />
                {node.icon && (
                  <image
                    href={node.icon.source}
                    x={10}
                    y={14}
                    width={32}
                    height={32}
                    aria-hidden="true"
                  />
                )}
                <text
                  x={node.icon ? 50 : 10}
                  y={26}
                  fontSize={11}
                  fontWeight={700}
                  fill="#20342e"
                >
                  {node.label}
                </text>
                <text
                  x={node.icon ? 50 : 10}
                  y={44}
                  fontSize={10}
                  fill="#435951"
                >
                  {node.resource.service} · {node.resource.kind}
                </text>
              </g>
            );
          })}
          <text x={16} y={layout.height - 21} fontSize={10} fill="#334a45">
            Ostya · {title.slice(0, 68)}
          </text>
          <text x={16} y={layout.height - 8} fontSize={9} fill="#334a45">
            Scan {scan} · Revision {version}
          </text>
        </svg>
      </div>
      <div
        className="border-border-neutral-secondary rounded-lg border p-3 text-sm"
        aria-live="polite"
      >
        {inspectedNode ? (
          <>
            <h3 className="font-semibold">{resourceLabel(inspectedNode)}</h3>
            <p className="break-all" translate="no">
              {inspectedNode.nativeId}
            </p>
            <p className="text-text-neutral-secondary">
              {inspectedNode.region}
              {inspectedNode.placement?.zone
                ? ` · ${inspectedNode.placement.zone}`
                : ""}
              {!inspectedNode.placement &&
                inspectedNode.region !== "global" &&
                " · Network placement unverified"}
            </p>
          </>
        ) : inspectedEdge ? (
          <>
            <h3 className="font-semibold">{inspectedEdge.caption}</h3>
            <p className="break-all">
              From {endpoint(inspectedEdge.evidence.source)}
            </p>
            <RelationshipDetails
              edge={inspectedEdge.evidence}
              target={endpoint(inspectedEdge.evidence.target)}
            />
          </>
        ) : (
          <p className="text-text-neutral-secondary">
            Select a resource or relationship to inspect its evidence.
          </p>
        )}
        {references.length > 0 && (
          <ul
            aria-label="Source evidence"
            className="text-text-neutral-secondary mt-2 space-y-1 text-xs"
          >
            {references.map((fact) => (
              <li key={fact} className="break-all" title={fact}>
                {sourceLabels[fact] ?? fact}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
