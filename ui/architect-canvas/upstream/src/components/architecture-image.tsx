import type { ComponentPropsWithRef, ReactNode } from "react";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { LoaderCircle, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { focusDiagram } from "@/lib/diagram-svg-focus";
import type { ServiceDetails, ServiceId } from "@/lib/service-details";
import { Skeleton } from "@/components/ui/skeleton";
import { mostReadableDiagram, renderDiagramCandidates } from "@/lib/diagram-display";
import { renderDiagram } from "@/lib/mermaid-renderer";
import type { RenderedDiagram } from "@/lib/mermaid-renderer";
export type { RenderedDiagram } from "@/lib/mermaid-renderer";

export function DiagramCanvasViewport({ className, ...props }: ComponentPropsWithRef<"div">) {
  return <div className={className ? `diagram-scroll ${className}` : "diagram-scroll"} tabIndex={0}
    role="region" aria-label="Architecture canvas" {...props} />;
}

export function DiagramCanvasStage({ artwork, scale, inspectionRight = 0, inspectionBottom = 0, children }: {
  artwork?: RenderedDiagram | null; scale: number; inspectionRight?: number; inspectionBottom?: number; children: ReactNode;
}) {
  return <div className="diagram-stage" style={{
    width: artwork ? artwork.width * scale + 32 + inspectionRight : "100%",
    height: artwork ? artwork.height * scale + 32 + inspectionBottom : "100%",
    paddingRight: 16 + inspectionRight,
    paddingBottom: 16 + inspectionBottom,
  }}>{children}</div>;
}

export function ArchitectureImage({
  referenceNodes,onSelectReference, serviceContent,
  sources,
  viewport,
  name,
  onRendered,
  onLayout,
  scale = 1,
  services,
  selectedService,
  selectedConnection,
  displayed, editing=false, overlay,
  inspectInDialog = false,
  onSelectService,
}: {
  serviceContent?: (id: string) => ReactNode;
  referenceNodes?:{id:string;capabilityId:string;name:string}[];
  onSelectReference?:(id:string)=>void;
  sources: readonly string[];
  viewport: { width: number; height: number };
  services: Pick<ServiceDetails, "id" | "name" | "instance">[];
  displayed?: RenderedDiagram|null;
  editing?:boolean;
  overlay?:ReactNode;
  selectedService?: ServiceId;
  selectedConnection?:{from:string;to:string;occurrence:number};
  onSelectService: (id: ServiceId, control: HTMLButtonElement) => void;
  inspectInDialog?: boolean;
  scale?: number;
  onLayout?: (scale: number) => void;
  name: string;
  onRendered: (diagram: RenderedDiagram) => void;
}) {
  const sourceKey = JSON.stringify(sources);
  const [results, setResults] = useState<{ key: string; diagrams: RenderedDiagram[] } | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const original = mostReadableDiagram(results?.diagrams ?? [], viewport);
  const diagram = displayed?.source===original?.source ? displayed??original : original;
  const ready = results?.key === sourceKey;
  // Workload findings and their account labels remain legible during inspection.
  const keepContext = Boolean(serviceContent);
  const focused = useMemo(
    () =>
      ready && diagram && selectedService && !editing
        ? focusDiagram(diagram.svg, selectedService,selectedConnection,keepContext)
        : null,
    [diagram, ready, selectedService,selectedConnection,editing,keepContext],
  );
  useLayoutEffect(() => {
    onLayout?.(scale);
  }, [scale, diagram, onLayout]);
  useLayoutEffect(() => {
    if (ready && original) onRendered(original);
  }, [ready, original, onRendered]);
  useEffect(() => {
    let active = true;
    renderDiagramCandidates(JSON.parse(sourceKey) as string[], renderDiagram)
      .then((diagrams) => {
        if (active) {
          setResults({ key: sourceKey, diagrams });
          setFailedKey(null);
        }
      })
      .catch(() => {
        if (active) setFailedKey(sourceKey);
      });
    return () => {
      active = false;
    };
  }, [sourceKey, retry]);
  if (failedKey === sourceKey)
    return (
      <div className="diagram-feedback" role="alert">
        <TriangleAlert aria-hidden="true" />
        <h3>The diagram couldn’t be rendered</h3>
        <p>Try rendering the saved architecture again.</p>
        <Button
          variant="outline"
          onClick={() => {
            setFailedKey(null);
            setRetry((n) => n + 1);
          }}
        >
          Try again
        </Button>
      </div>
    );
  if (!diagram)
    return (
      <div className="diagram-loading" role="status">
        <Skeleton className="h-12 w-40" />
        <div className="skeleton-stem" />
        <Skeleton className="h-16 w-56" />
        <div className="skeleton-stem" />
        <div className="flex gap-8">
          <Skeleton className="h-28 w-36" />
          <Skeleton className="h-28 w-36" />
        </div>
        <span>
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />{" "}
          Preparing your architecture…
        </span>
      </div>
    );
  return (
    <>
      <div
        className="architecture-artwork"
        style={{ width: diagram.width * scale, height: diagram.height * scale }}
      >
        <img
          className="architecture-image"
          src={focused?.url || diagram.url}
          width={diagram.width}
          height={diagram.height}
          alt={services.length ? `${name}. Services: ${services.map(s => s.name).join(", ")}. Select a service to inspect its role and connections.` : name}
          style={{
            width: diagram.width * scale,
            height: diagram.height * scale,
          }}
          draggable={false}
        />
        {ready && !editing &&
          diagram.services.map((region) => {
            const reference=referenceNodes?.find(r=>r.id===region.id);
            if(reference)return <button key={region.id} type="button" className="service-hit-target" aria-label={`Inspect shared capability ${reference.name}`} style={{left:region.x*scale,top:region.y*scale,width:region.width*scale,height:region.height*scale}} onClick={()=>onSelectReference?.(reference.capabilityId)}/>;
            const service = services.find((s) => s.id === region.id);
            return (
              service && (
                <button
                  key={region.id}
                  type="button"
                  className="service-hit-target"
                  data-service-id={region.id}
                  data-connected={
                    !!focused?.nodes.has(region.id) &&
                    selectedService !== region.id
                  }
                  aria-label={`Inspect ${service.name}, ${service.instance}`}
                  aria-haspopup={inspectInDialog ? "dialog" : undefined}
                  aria-pressed={inspectInDialog ? undefined : selectedService === region.id}
                  aria-controls={inspectInDialog || serviceContent ? undefined : "service-details"}
                  title={`${service.name} · ${service.instance} — select for details`}
                  style={{
                    left: region.x * scale,
                    top: region.y * scale,
                    width: region.width * scale,
                    height: region.height * scale,
                  }}
                  onClick={event => onSelectService(region.id, event.currentTarget)}
                >{serviceContent?.(region.id)}</button>
              )
            );
          })}
        {ready && overlay}
      </div>
      <span className="sr-only" role="status">
        {focused &&
          `${services.find((service) => service.id === selectedService)?.name} selected. ${keepContext ? "Direct connections are highlighted. Press Escape to clear the highlight." : `${selectedConnection ? "The selected interaction is highlighted" : "Direct connections are highlighted"}; the rest of the diagram is dimmed. Close service details or press Escape to clear the highlight.`}`}
      </span>
      {!ready && (
        <span className="render-indicator" role="status">
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />{" "}
          Updating diagram…
        </span>
      )}
    </>
  );
}
