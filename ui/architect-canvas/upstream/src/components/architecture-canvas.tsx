import type { CanvasSource } from "../../../protocol";
import { LayoutActions, LayoutOverlay } from "./diagram-layout-editor";
import { useDiagramLayout } from "@/lib/use-diagram-layout";
import type { LayoutChatStatus, LayoutComposer } from "@/lib/use-diagram-layout";
import type { LayoutVariant } from "../../shared/diagram-layout";
import { renderDiagram } from "@/lib/mermaid-renderer";
import {DesignSecurity} from './design-security';
import { AwsTechnicalReview } from './aws-technical-review';
import { Soc2Review } from './soc2-review';
import type {AccountSecuritySettings} from '../../shared/design-security';
import {Tabs,TabsList,TabsTrigger,TabsContent} from './ui/tabs';
import { CostEstimatePanel } from "@/components/cost-estimate";
import type { CostAssumptions } from "../../shared/cost-estimate";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import {
  ArrowDownToLine,
  GitBranch,
  History,
  Maximize2,
  Network,
  Settings2,
  ShieldCheck,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ArchitectureImage, DiagramCanvasStage, DiagramCanvasViewport } from "@/components/architecture-image";
import { ArchitectureSearch } from "@/components/architecture-search";
import { ServiceInspector } from "@/components/service-inspector";
import { ProfileDesignReview } from "@/components/profile-design-review";
import { getServices } from "@/lib/service-details";
import type { ServiceId, ServiceContext } from "@/lib/service-details";
import { ArchitectureMinimap } from "@/components/architecture-minimap";
import type { RenderedDiagram } from "@/components/architecture-image";
import { CloudMark } from "@/components/brand";
import { diagramSource } from "@/lib/demo";
import { serviceIcons } from "@/lib/cloud-icons";
import type { Project, Revision } from "@/lib/demo";
import { cn } from "@/lib/utils";
import { useSaved } from "@/lib/storage";
import { defaultDiagramDisplay, resolveDiagramEngine, diagramDisplayStorageKey, diagramDisplayVariants, diagramViewScales, migrateDiagramDisplay, mostReadableDiagram, renderDiagramCandidates, validDiagramDisplay, withDiagramSpacing } from "@/lib/diagram-display";
import { withCanvasTheme } from "@/lib/diagram-theme";
import { diagramEngineSource } from "@/lib/diagram-display";
import type { DiagramDisplay } from "@/lib/diagram-display";
import { cloudMode } from "@/lib/cloud-client";
import { architectureSvgExport } from "@/lib/architecture-svg-export";
import { awsTopologyDiagramSources, hasAwsOperationalLinks, withAwsOperationalLinks } from "@/lib/aws-topology-renderer";
import { reviewAwsTopology } from "../../shared/aws-topology";
import { awsSharedReferences } from "../../shared/aws-topology-presentation";

export function IconButton({
  label,
  children,
  onClick,
  disabled = false,
}: {
  label: string;
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={label}
          onClick={onClick}
          disabled={disabled}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function canvasSources(project: Project, architecture: Revision["architecture"],
  layout: DiagramDisplay["layout"], spacing: DiagramDisplay["spacing"], engine: DiagramDisplay["engine"],
  saved?: LayoutVariant) {
  const selected = saved ? saved.engine : engine;
  const variants = saved ? [saved] : diagramDisplayVariants({
    layout: selected === "elk" && layout === "automatic" ? "vertical" : layout,
    spacing: selected === "elk" && spacing === "automatic" ? "compact" : spacing,
  });
  const useAws = project.provider === "AWS" && project.kind !== "agent" && (!saved || saved.rendererId === "aws-topology");
  const nativeVariants = !saved && selected !== "elk" && layout === "automatic" && !architecture.design?.awsTopology?.presentation
    ? variants.filter(v => v.direction === "LR") : variants;
  const aws = useAws && awsTopologyDiagramSources(architecture.design, architecture.enterprise, nativeVariants);
  return (aws || variants.map(v => withDiagramSpacing(
    diagramSource(project, architecture, serviceIcons[project.provider], v.direction, true), v.spacing, selected,
  ))).map(source => diagramEngineSource(source, selected));
}

export function ArchitectureCanvas({
  enterpriseView,enterpriseReferences,onEnterpriseReference,enterpriseContextRequest=0,enterpriseReviewRequired=false,
  project,
  revision,
  historical,
  onLatest,
  onHistory,
  pending,
  onAskService,
  architecturalProfile,
  onCostAssumptions,
  onAskTechnical,
  onResolveCost,accountSecurity,onSecuritySettings,onSecuritySelection,onResolveSecurity,securityContextRequest=0,
  registerLayoutComposer,onLayoutChat,onAskLayout,embeddedSource,renderEmbeddedReview,
}: {
  embeddedSource?:CanvasSource;
  renderEmbeddedReview?: (tab: "security" | "soc2" | "technical", onDiagram: (subject?: string, edgeIndex?: number) => void) => ReactNode;
  registerLayoutComposer?:(value:LayoutComposer|null)=>void;
  onLayoutChat?:(value:LayoutChatStatus|null)=>void;
  onAskLayout?:(selection?:string)=>void;
  enterpriseReviewRequired?:boolean;
  enterpriseContextRequest?:number;
  enterpriseView?:ReactNode;
  enterpriseReferences?:{id:string;capabilityId:string;name:string}[];
  onEnterpriseReference?:(id:string)=>void;
  accountSecurity:AccountSecuritySettings;
  securityContextRequest?:number;
  onSecuritySettings:()=>void;
  onSecuritySelection:(id:string|null,scope?:Project["securityScope"])=>void;
  onResolveSecurity:(prompt:string,ref:{reportId:string;findingId:string})=>void;
  project: Project;
  onCostAssumptions: (value: CostAssumptions) => void;
  onAskTechnical: (text: string) => void;
  onResolveCost: (prompt:string)=>void;
  revision: Revision;
  historical: boolean;
  onLatest: () => void;
  onHistory: () => void;
  pending: boolean;
  onAskService: (context: ServiceContext, action: "explain" | "change") => void;
  architecturalProfile: import("../../shared/architectural-profiles").ArchitecturalProfile | null;
}) {
  const showSecurity = !embeddedSource || !!renderEmbeddedReview;
  const showTechnicalReview = showSecurity && project.provider === "AWS" && project.kind !== "agent";
  const [savedTab,setSecurityTab]=useState(()=>{try{return sessionStorage.getItem('ostya.architecture-tab.'+project.id)||'diagram'}catch{return 'diagram'}});
  const availableTabs = ["diagram", ...(showSecurity ? ["security"] : []), ...(showTechnicalReview ? ["soc2", "technical"] : []), ...(enterpriseView ? ["enterprise"] : [])];
  const securityTab = availableTabs.includes(savedTab) ? savedTab : "diagram";
  useEffect(()=>{if(!securityContextRequest)return;setSecurityTab('security');try{sessionStorage.setItem('ostya.architecture-tab.'+project.id,'security')}catch{/* Optional preference. */}requestAnimationFrame(()=>{const details=document.querySelector<HTMLDetailsElement>('.security-policy');if(details){details.open=true;details.scrollIntoView({block:'start'})}})},[securityContextRequest,project.id]);
  useEffect(()=>{if(enterpriseContextRequest){const frame=requestAnimationFrame(()=>setSecurityTab("enterprise"));return()=>cancelAnimationFrame(frame)}},[enterpriseContextRequest]);
  const diagramPosition=useRef({left:0,top:0});
  const changeTab=(value:string)=>{if(value!=='diagram'&&scrollRef.current)diagramPosition.current={left:scrollRef.current.scrollLeft,top:scrollRef.current.scrollTop};setSecurityTab(value);try{sessionStorage.setItem('ostya.architecture-tab.'+project.id,value)}catch{/* Optional view preference. */}if(value==='diagram')requestAnimationFrame(()=>scrollRef.current?.scrollTo(diagramPosition.current.left,diagramPosition.current.top));};
  const [display, setDisplay] = useSaved<DiagramDisplay>(
    diagramDisplayStorageKey,
    () => {
      if (cloudMode) return defaultDiagramDisplay;
      try {
        return migrateDiagramDisplay(JSON.parse(localStorage.getItem("ostya.diagram-display.v1") || "null"));
      } catch {
        return defaultDiagramDisplay;
      }
    },
    validDiagramDisplay,
  );
  const displayEngine = resolveDiagramEngine(display);
  const [zoom, setZoom] = useState<number | "readable" | "overview">(() => {
    const usesFlowLayout = Boolean(revision.architecture.design?.awsTopology?.presentation);
    return usesFlowLayout && window.matchMedia("(max-width: 640px)").matches ? "readable" : display.view;
  });
  const [expanded, setExpanded] = useState(false);
  const conversationHandoff = useRef(false);
  useEffect(() => {
    if (expanded || !conversationHandoff.current) return;
    let frame = 0;
    let attempts = 0;
    const focusComposer = () => {
      const input = document.getElementById("message");
      input?.focus();
      if (document.activeElement !== input && ++attempts < 10)
        frame = requestAnimationFrame(focusComposer);
      else conversationHandoff.current = false;
    };
    // Let the dialog's focus trap unmount before handing the user back to chat.
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(focusComposer);
    });
    return () => cancelAnimationFrame(frame);
  }, [expanded]);
  const [selection, setSelection] = useState<{
    id: ServiceId;
    revisionId: string;
  } | null>(null);
  const [securityEdge,setSecurityEdge]=useState<{revisionId:string;index:number}|null>(null);
  const [detailsVisible, setDetailsVisible] = useState(true);
  const searchOpen = useRef(false);
  const onSearchOpenChange = useCallback((open: boolean) => {
    searchOpen.current = open;
  }, []);
  const serviceNavigation = useRef<{
    id: ServiceId;
    revisionId: string;
    source: string;
  } | null>(null);
  const services = getServices(project, revision);
  const selected =
    selection?.revisionId === revision.id
      ? services.find((s) => s.id === selection.id)
      : undefined;
  const suppressServiceClick = useRef(false);
  const selectService = (id: ServiceId) => {
    setSecurityEdge(null);
    if (!suppressServiceClick.current) {
      setSelection({ id, revisionId: revision.id });
      setDetailsVisible(true);
    }
  };
  const closeService = () => {
    setSecurityEdge(null);
    serviceNavigation.current = null;
    setSelection(null);
    requestAnimationFrame(() =>
      scrollRef.current
        ?.querySelector<HTMLButtonElement>(
          `[data-service-id="${selected?.id}"]`,
        )
        ?.focus({ preventScroll: true }),
    );
  };
  const askService = (action: "explain" | "change") => {
    serviceNavigation.current = null;
    if (!selected) return;
    conversationHandoff.current = expanded;
    setExpanded(false);
    setSelection(null);
    onAskService({ serviceId: selected.id, revisionId: revision.id }, action);
  };
  const [minimapOpen, setMinimapOpen] = useState(false);
  const [showOperations, setShowOperations] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(
    null,
  );
  const attachScrollElement = useCallback((element: HTMLDivElement | null) => {
    scrollRef.current = element;
    setScrollElement(element);
  }, []);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [reported, setRendered] = useState<{projectId:string;revisionId:string;image:RenderedDiagram} | null>(null);
  const candidate=reported?.projectId===project.id&&reported?.revisionId===revision.id?reported.image:null;
  const receiveArtwork=useCallback((image:RenderedDiagram)=>setRendered({projectId:project.id,revisionId:revision.id,image}),[project.id,revision.id]);
  const renderVariant = (variant: LayoutVariant) => renderDiagram(canvasSources(project, revision.architecture,
    display.layout, display.spacing, displayEngine, variant)[0]);
  const renderAutomatic=async()=>{
    const sources = canvasSources(project, revision.architecture, display.layout, display.spacing, displayEngine);
    const diagrams=await renderDiagramCandidates(sources,renderDiagram);
    const automatic=mostReadableDiagram(diagrams,viewport);
    if(!automatic)throw new Error("The automatic diagram could not be rendered.");
    return automatic;
  };
  const layout = useDiagramLayout(project,revision,candidate,historical,renderVariant,renderAutomatic,onLayoutChat);
  const artwork = layout.display.image ?? candidate;
  const showOperationalLinks = showOperations || Boolean(layout.edit);
  const rendered = useMemo(() => artwork && withCanvasTheme(withAwsOperationalLinks(artwork, showOperationalLinks), display.theme), [artwork, showOperationalLinks, display.theme]);
  const pinnedSource=layout.artworkSource;
  const layoutVariant=layout.variant;
  useLayoutEffect(()=>{
    if(!registerLayoutComposer)return;
    registerLayoutComposer({selection:layout.selectionText,ready:layout.canEdit&&!layout.stale,busy:layout.planning||layout.saving,
      request:layout.request,stop:layout.stop,canLeave:layout.canLeave,showPreview:()=>changeTab("diagram")});
    return ()=>registerLayoutComposer(null);
  });
  const scaleRef = useRef(1);
  const centerFrame = useRef<number | null>(null);
  const zoomFrame = useRef<number | null>(null);
  const zoomAnchor = useRef<{
    x: number;
    y: number;
    viewportX: number;
    viewportY: number;
  } | null>(null);
  const pan = useRef<{
    element: HTMLDivElement;
    pointerId: number;
    x: number;
    y: number;
    left: number;
    top: number;
    serviceId?: ServiceId;
    moved: boolean;
  } | null>(null);
  const narrowCanvas = viewport.width > 0 && viewport.width < 600;
  const sources = useMemo(
    () => pinnedSource ? [pinnedSource] : canvasSources(project, revision.architecture, display.layout, display.spacing, displayEngine, layoutVariant),
    [pinnedSource, layoutVariant, project, revision.architecture, display.layout, display.spacing, displayEngine],
  );
  const engine = layoutVariant ? layoutVariant.engine ?? "ostya" : displayEngine;
  const source = rendered && sources.includes(rendered.source) ? rendered.source : null;
  useEffect(() => {
    const element = scrollElement;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      setViewport({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [scrollElement]);
  const scales = rendered && viewport.width && viewport.height
    ? diagramViewScales(rendered, viewport)
    : { readable: 1, overview: 1 };
  const scale =
    typeof zoom === "number" ? zoom : scales[zoom];
  const stopPanning = useCallback(() => {
    const current = pan.current;
    if (!current) return;
    pan.current = null;
    delete current.element.dataset.panning;
    if (current.element.hasPointerCapture(current.pointerId))
      current.element.releasePointerCapture(current.pointerId);
  }, []);
  const centerDiagram = useCallback((readingOrigin?: { x: number; y: number }) => {
    if (centerFrame.current !== null) cancelAnimationFrame(centerFrame.current);
    let attempts = 0;
    const center = () => {
      centerFrame.current = null;
      const element = scrollRef.current;
      if (!element) return;
      const image = element.querySelector<HTMLImageElement>(
        ".architecture-image",
      );
      if (image) {
        const imageRect = image.getBoundingClientRect();
        if (
          Math.abs(
            imageRect.width -
              Number(image.getAttribute("width")) * scaleRef.current,
          ) > 1 &&
          attempts++ < 10
        ) {
          centerFrame.current = requestAnimationFrame(center);
          return;
        }
        const viewportRect = element.getBoundingClientRect();
        // Inspector clearance is scrollable space, not part of the diagram.
        element.scrollLeft +=
          imageRect.left -
          viewportRect.left -
          element.clientLeft +
          (readingOrigin ? readingOrigin.x * scaleRef.current : imageRect.width / 2) -
          element.clientWidth / 2;
        if (readingOrigin) {
          element.scrollTop += imageRect.top - viewportRect.top - element.clientTop +
            readingOrigin.y * scaleRef.current - element.clientHeight / 2;
          return;
        }
      } else
        element.scrollLeft = Math.max(
          0,
          (element.scrollWidth - element.clientWidth) / 2,
        );
      element.scrollTop = 0;
    };
    centerFrame.current = requestAnimationFrame(center);
  }, []);
  const zoomAt = useCallback(
    (next: number, clientX?: number, clientY?: number) => {
      serviceNavigation.current = null;
      const element = scrollRef.current;
      const image = element?.querySelector<HTMLImageElement>(
        ".architecture-image",
      );
      if (!element || !image || !image.complete || next === scaleRef.current)
        return;
      const viewportRect = element.getBoundingClientRect();
      const imageRect = image.getBoundingClientRect();
      if (!imageRect.width || !imageRect.height) return;
      const x =
        clientX ??
        viewportRect.left + element.clientLeft + element.clientWidth / 2;
      const y =
        clientY ??
        viewportRect.top + element.clientTop + element.clientHeight / 2;
      zoomAnchor.current = {
        x: (x - imageRect.left) / imageRect.width,
        y: (y - imageRect.top) / imageRect.height,
        viewportX: x - viewportRect.left - element.clientLeft,
        viewportY: y - viewportRect.top - element.clientTop,
      };
      if (centerFrame.current !== null)
        cancelAnimationFrame(centerFrame.current);
      stopPanning();
      scaleRef.current = next;
      setZoom(next);
    },
    [stopPanning],
  );
  useLayoutEffect(() => {
    scaleRef.current = scale;
  }, [scale]);
  const applyZoomAnchor = useCallback((imageScale: number) => {
    const anchor = zoomAnchor.current;
    if (!anchor || Math.abs(imageScale - scaleRef.current) > 0.000001) return;
    if (zoomFrame.current !== null) cancelAnimationFrame(zoomFrame.current);
    let attempts = 0;
    const apply = () => {
      zoomFrame.current = null;
      if (zoomAnchor.current !== anchor) return;
      const element = scrollRef.current;
      const image = element?.querySelector<HTMLImageElement>(
        ".architecture-image",
      );
      if (!element || !image) return;
      const imageRect = image.getBoundingClientRect();
      const expectedWidth = Number(image.getAttribute("width")) * imageScale;
      // The SVG may commit its new size after its parent. Anchor only once that size is laid out.
      if (Math.abs(imageRect.width - expectedWidth) > 1 && attempts++ < 10) {
        zoomFrame.current = requestAnimationFrame(apply);
        return;
      }
      const viewportRect = element.getBoundingClientRect();
      element.scrollLeft +=
        imageRect.left -
        viewportRect.left -
        element.clientLeft +
        anchor.x * imageRect.width -
        anchor.viewportX;
      element.scrollTop +=
        imageRect.top -
        viewportRect.top -
        element.clientTop +
        anchor.y * imageRect.height -
        anchor.viewportY;
      zoomAnchor.current = null;
    };
    zoomFrame.current = requestAnimationFrame(apply);
  }, []);
  const canvasVisible = viewport.width > 0 && viewport.height > 0;
  const readingOrigin = zoom === "readable" ? rendered?.readingOrigin : undefined;
  const renderedSource=rendered?.source;
  useLayoutEffect(() => {
    if (!canvasVisible || renderedSource!==source) return;
    zoomAnchor.current = null;
    centerDiagram(readingOrigin);
    return () => {
      if (centerFrame.current !== null)
        cancelAnimationFrame(centerFrame.current);
    };
  }, [renderedSource, source, expanded, scrollElement, canvasVisible, centerDiagram, readingOrigin]);
  useLayoutEffect(() => {
    if (zoom === "overview") centerDiagram();
  }, [scale, zoom, centerDiagram]);
  const diagramReady = source !== null;
  const inspectionRight = selected && detailsVisible && !narrowCanvas ? 344 : 0;
  const inspectionBottom =
    selected && detailsVisible && narrowCanvas ? viewport.height * 0.7 + 16 : 0;
  const navigateToService = (id: ServiceId) => {
    if (!source) return;
    stopPanning();
    zoomAnchor.current = null;
    if (centerFrame.current !== null) cancelAnimationFrame(centerFrame.current);
    if (zoomFrame.current !== null) cancelAnimationFrame(zoomFrame.current);
    serviceNavigation.current = { id, revisionId: revision.id, source };
    setSelection({ id, revisionId: revision.id });
    setDetailsVisible(true);
    setZoom(1.15);
  };
  useLayoutEffect(() => {
    const request = serviceNavigation.current;
    if (!request) return;
    if (request.source !== source || request.revisionId !== revision.id) {
      serviceNavigation.current = null;
      return;
    }
    let frame = 0;
    let attempts = 0;
    const reveal = () => {
      if (serviceNavigation.current !== request) return;
      const element = scrollRef.current;
      const target = element?.querySelector<HTMLButtonElement>(
        `[data-service-id="${request.id}"]`,
      );
      const image = element?.querySelector<HTMLImageElement>(
        ".architecture-image",
      );
      const region = rendered?.services.find(
        (service) => service.id === request.id,
      );
      if (!element || !target || !image || !region) return;
      if (
        Math.abs(
          image.getBoundingClientRect().width -
            Number(image.getAttribute("width")) * scale,
        ) > 1 &&
        attempts++ < 10
      ) {
        frame = requestAnimationFrame(reveal);
        return;
      }
      const bounds = element.getBoundingClientRect();
      const inspector = element
        .closest(".architecture-panel")
        ?.querySelector<HTMLElement>(".service-inspector");
      const card = inspector?.getBoundingClientRect();
      const left = bounds.left + element.clientLeft + 16;
      const top = bounds.top + element.clientTop + 16;
      const right =
        card && !narrowCanvas
          ? Math.min(bounds.left + element.clientWidth - 16, card.left - 16)
          : bounds.left + element.clientWidth - 16;
      const bottom =
        card && narrowCanvas
          ? Math.min(bounds.top + element.clientHeight - 16, card.top - 16)
          : bounds.top + element.clientHeight - 16;
      const targetScale = Math.max(
        0.5,
        Math.min(
          1.15,
          (right - left) / region.width,
          (bottom - top) / region.height,
        ),
      );
      if (Math.abs(scale - targetScale) > 0.01) {
        setZoom(targetScale);
        return;
      }
      const node = target.getBoundingClientRect();
      element.scrollLeft += node.left + node.width / 2 - (left + right) / 2;
      element.scrollTop += node.top + node.height / 2 - (top + bottom) / 2;
      inspector
        ?.querySelector<HTMLElement>("h3")
        ?.focus({ preventScroll: true });
      serviceNavigation.current = null;
    };
    // Wait for the image scale and the inspector to commit before positioning.
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(reveal);
    });
    return () => cancelAnimationFrame(frame);
  }, [
    scale,
    source,
    revision.id,
    rendered,
    scrollElement,
    selection,
    narrowCanvas,
  ]);
  useEffect(() => {
    const element = scrollElement;
    if (!element || !diagramReady) return;
    const wheel = (event: WheelEvent) => {
      // Keep browser zoom and horizontal/Shift-wheel scrolling available.
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        !event.deltaY ||
        Math.abs(event.deltaX) > Math.abs(event.deltaY)
      )
        return;
      event.preventDefault();
      const unit =
        event.deltaMode === 1
          ? 16
          : event.deltaMode === 2
            ? element.clientHeight
            : 1;
      const delta = Math.max(-160, Math.min(160, event.deltaY * unit));
      const current = scaleRef.current;
      const next = Math.max(
        Math.min(0.25, current),
        Math.min(3, current * Math.exp(-delta * 0.0015)),
      );
      zoomAt(next, event.clientX, event.clientY);
    };
    element.addEventListener("wheel", wheel, { passive: false });
    window.addEventListener("blur", stopPanning);
    return () => {
      element.removeEventListener("wheel", wheel);
      window.removeEventListener("blur", stopPanning);
      stopPanning();
      if (zoomFrame.current !== null) cancelAnimationFrame(zoomFrame.current);
    };
  }, [scrollElement, diagramReady, zoomAt, stopPanning]);
  const startPanning = (event: ReactPointerEvent<HTMLDivElement>) => {
    serviceNavigation.current = null;
    suppressServiceClick.current = false;
    if (
      !diagramReady ||
      event.button !== 0 ||
      event.pointerType === "touch" ||
      ((event.target as Element).closest("button,a,input,textarea,select") &&
        !(event.target as Element).closest("[data-service-id]"))
    )
      return;
    const element = event.currentTarget;
    const rect = element.getBoundingClientRect();
    if (
      event.clientX - rect.left >= element.clientWidth + element.clientLeft ||
      event.clientY - rect.top >= element.clientHeight + element.clientTop
    )
      return;
    event.preventDefault();
    const target = (event.target as Element).closest<HTMLButtonElement>(
      "[data-service-id]",
    );
    (target || element).focus({ preventScroll: true });
    element.setPointerCapture(event.pointerId);
    element.dataset.panning = "true";
    pan.current = {
      element,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: element.scrollLeft,
      top: element.scrollTop,
      serviceId: target?.dataset.serviceId as ServiceId | undefined,
      moved: false,
    };
  };
  const movePan = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = pan.current;
    if (!current || current.pointerId !== event.pointerId) return;
    event.preventDefault();
    if (Math.hypot(event.clientX - current.x, event.clientY - current.y) > 5)
      current.moved = true;
    if (!current.moved) return;
    current.element.scrollLeft = current.left - (event.clientX - current.x);
    current.element.scrollTop = current.top - (event.clientY - current.y);
  };
  const finishPanning = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = pan.current;
    if (!current || current.pointerId !== event.pointerId) return;
    suppressServiceClick.current = current.moved;
    const serviceId = !current.moved && current.serviceId;
    stopPanning();
    if (serviceId) selectService(serviceId);
  };
  const resetZoom = (mode: "overview" | "readable") => {
    serviceNavigation.current = null;
    stopPanning();
    zoomAnchor.current = null;
    setZoom(mode);
    setDisplay((current) => ({ ...current, view: mode }));
    centerDiagram(mode === "readable" ? rendered?.readingOrigin : undefined);
  };
  const changeDisplay = (change: Partial<Pick<DiagramDisplay, "layout" | "spacing" | "engine">>) => {
    serviceNavigation.current = null;
    stopPanning();
    zoomAnchor.current = null;
    if (change.engine && layoutVariant) layout.setAutomatic(true);
    const next = { ...display, ...change };
    if (candidate && !canvasSources(project, revision.architecture, next.layout, next.spacing, resolveDiagramEngine(next)).includes(candidate.source)) setRendered(null);
    setDisplay((current) => ({ ...current, ...change }));
    setZoom(display.view);
  };
  const toggleExpanded = () => setExpanded((value) => !value);
  const download = async (savedImage?:RenderedDiagram, lastSaved=false) => {
    let svg: string;
    try {
      const image=savedImage??await layout.baseForExport(lastSaved);
      if(!image)return;
      svg = architectureSvgExport(withCanvasTheme(withAwsOperationalLinks(image, showOperationalLinks), display.theme).svg, project.name, revision.number);
      if (embeddedSource) {
        const document = new DOMParser().parseFromString(svg, "image/svg+xml");
        const metadata = document.createElementNS("http://www.w3.org/2000/svg", "metadata");
        metadata.setAttribute("id", "ostya-hunter-evidence");
        metadata.textContent = JSON.stringify(embeddedSource);
        document.documentElement.prepend(metadata);
        svg = new XMLSerializer().serializeToString(document);
      }
    } catch {
      toast.error("The diagram could not be exported. Please try again.");
      return;
    }
    const url = URL.createObjectURL(
      new Blob([svg], { type: "image/svg+xml" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = `${project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-v${revision.number}.svg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.success(`Architecture v${revision.number} exported as SVG`);
  };
  const { multiZone, design } = revision.architecture;
  const displayedTopology = design?.awsTopology && revision.architecture.enterprise
    ? reviewAwsTopology(design.awsTopology, revision.architecture.enterprise)
    : undefined;
  const placementReviews = displayedTopology?.reviews ?? [];
  const diagramReferences = design && displayedTopology
    ? awsSharedReferences(design.graph, displayedTopology.topology, revision.architecture.enterprise)
    : enterpriseReferences;
  const enterpriseTab = useRef<HTMLButtonElement>(null);
  const diagramTab = useRef<HTMLButtonElement>(null);
  const openReviewOnDiagram = (subject?: string, edgeIndex?: number) => {
    changeTab("diagram");
    requestAnimationFrame(() => {
      diagramTab.current?.focus({ preventScroll: true });
      if (!subject || !services.some(service => service.id === subject)) return;
      selectService(subject);
      if (edgeIndex !== undefined) setSecurityEdge({ revisionId: revision.id, index: edgeIndex });
    });
  };
  const canvas = (
    <section
      className={cn("architecture-panel compact-architecture", expanded && "expanded-canvas")}
      aria-label="Current architecture"
      onKeyDown={(event) => {
        if (event.key === "Escape" && selected) {
          event.stopPropagation();
          stopPanning();
          closeService();
        }
      }}
    >
      <Tabs value={securityTab} onValueChange={changeTab} className="architecture-view-tabs">
      <div className="canvas-heading">
        <div className="canvas-title">
          <Network aria-hidden="true" />
          <h2>Architecture</h2>
          <Badge variant="outline">v{revision.number}</Badge>
          <span className="canvas-region">
            <CloudMark provider={project.provider} label />
            <span className="subheading-divider" aria-hidden="true" />
            {project.region}
          </span>
        </div>
        <div className="canvas-heading-tools">
          <TabsList aria-label="Architecture view">
            <TabsTrigger ref={diagramTab} value="diagram">Diagram</TabsTrigger>
            {showSecurity && <TabsTrigger value="security">Security</TabsTrigger>}
            {showTechnicalReview && <TabsTrigger value="soc2" translate="no">SOC 2</TabsTrigger>}
            {showTechnicalReview && <TabsTrigger value="technical">Technical review</TabsTrigger>}
            {enterpriseView && <TabsTrigger ref={enterpriseTab} value="enterprise">Shared capabilities</TabsTrigger>}
          </TabsList>
          <div className="canvas-heading-actions">
            <Button
              variant="ghost"
              size="sm"
              aria-label="Version history"
              title="Version history"
              onClick={() => {
                if (!layout.canLeave()) return;
                setExpanded(false);
                onHistory();
              }}
            >
              <History data-icon="inline-start" aria-hidden="true" />
              <span className="history-label">History</span>
            </Button>
            {layout.dirty ? <>
              <div className="layout-export-buttons">
                <Button type="button" size="sm" variant="outline" disabled={layout.saving||layout.stale||Boolean(layout.preview)}
                  onClick={()=>void layout.save(image=>void download(image))}>Save and export</Button>
                <Button type="button" size="sm" variant="outline" onClick={()=>void download(undefined,true)} disabled={layout.stale}>Export last saved</Button>
              </div>
              <div className="layout-export-menu">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="icon-sm" aria-label="Export layout">
                      <ArrowDownToLine aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem disabled={layout.saving||layout.stale||Boolean(layout.preview)}
                      onSelect={()=>void layout.save(image=>void download(image))}>Save and export</DropdownMenuItem>
                    <DropdownMenuItem disabled={layout.stale} onSelect={()=>void download(undefined,true)}>Export last saved</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </> : <Button
              variant="outline"
              size="sm"
              aria-label="Export SVG"
              title="Export SVG"
              onClick={()=>void download()}
              disabled={layout.stale || rendered?.source !== source}
            >
              <ArrowDownToLine data-icon="inline-start" aria-hidden="true" />
              <span className="canvas-export-label">Export SVG</span>
            </Button>}
          </div>
        </div>
      </div>
      {historical && (
        <div className="canvas-history-notice diagram-saved historical">
          <span className="status-dot" />
          Viewing revision {revision.number}
          <Button variant="link" size="sm" onClick={onLatest}>Back to latest</Button>
        </div>
      )}
      <TabsContent value="enterprise" className="ent-canvas-tab">{enterpriseView}</TabsContent>
      {showTechnicalReview && <TabsContent value="soc2" data-soc2-panel>
        {renderEmbeddedReview ? renderEmbeddedReview("soc2", openReviewOnDiagram) : <Soc2Review key={`${project.id}-${revision.id}`} project={project} revision={revision}
          onDiscuss={historical || pending ? undefined : onAskTechnical}
          onDiagram={({ nodeId, edgeIndex }) => {
            changeTab("diagram");
            requestAnimationFrame(() => {
              diagramTab.current?.focus({ preventScroll: true });
              if (!nodeId || !services.some(service => service.id === nodeId)) return;
              selectService(nodeId);
              if (edgeIndex !== undefined) setSecurityEdge({ revisionId: revision.id, index: edgeIndex });
            });
          }} />}
      </TabsContent>}
      {showTechnicalReview && <TabsContent value="technical" className="ent-canvas-tab">
        {renderEmbeddedReview ? renderEmbeddedReview("technical", openReviewOnDiagram) : <AwsTechnicalReview key={`${project.id}-${revision.id}`} project={project} revision={revision}
          historical={historical} pending={pending} onLatest={onLatest} onAsk={onAskTechnical}
          onDiagram={finding => {
            changeTab("diagram");
            const target = finding.to ?? finding.from;
            requestAnimationFrame(() => {
              diagramTab.current?.focus({ preventScroll: true });
              if (!services.some(service => service.id === target)) return;
              selectService(target);
              if (finding.edgeIndex !== undefined) setSecurityEdge({ revisionId: revision.id, index: finding.edgeIndex });
            });
          }} />}
      </TabsContent>}
      {renderEmbeddedReview && <TabsContent value="security" data-security-panel>
        {renderEmbeddedReview("security", openReviewOnDiagram)}
      </TabsContent>}
      {!embeddedSource && <TabsContent value="security" data-security-panel>{enterpriseReviewRequired&&<p className="ent-notice" role="note">Shared architecture context needs review. Saved Security findings retain their frozen evidence. <Button variant="link" size="sm" onClick={()=>changeTab("enterprise")}>Review shared capabilities</Button></p>}<DesignSecurity key={project.id+'-'+revision.id} project={project} revision={revision} settings={accountSecurity} profile={architecturalProfile} historical={historical} pending={pending} onSelection={onSecuritySelection} onSettings={onSecuritySettings} onResolve={onResolveSecurity} onDiagram={subject=>{changeTab('diagram');const target=subject.startsWith('edge:')?subject.split(':')[3]:subject;requestAnimationFrame(()=>{if(services.some(s=>s.id===target)){selectService(target);if(subject.startsWith("edge:")){setSecurityEdge({revisionId:revision.id,index:Number(subject.split(":")[1])});toast.info("Viewing interaction "+(Number(subject.split(":")[1])+1)+": "+(revision.architecture.design?.graph.edges[Number(subject.split(":")[1])]?.label||"Connection"));}}});}}/></TabsContent>}
      <TabsContent value="diagram" forceMount hidden={securityTab!=='diagram'}>
      {placementReviews.length > 0 && (
        <div className="ent-notice flex flex-wrap items-center justify-between gap-x-2 py-1">
          <span>{placementReviews.length} {placementReviews.length === 1 ? "resource needs" : "resources need"} account placement review.</span>
          <Button variant="link" size="sm" onClick={() => {
            changeTab("enterprise");
            enterpriseTab.current?.focus();
          }}>Review placements</Button>
        </div>
      )}
      <div className="canvas-assessments">
        {!embeddedSource && <><CostEstimatePanel key={`cost-${project.id}-${revision.id}`} project={project} revision={revision} assumptions={project.costAssumptions?.[revision.id]} onChange={onCostAssumptions} onResolve={onResolveCost} canResolve={!historical && !pending} />
        <ProfileDesignReview project={project} revision={revision} profile={architecturalProfile} pending={pending} /></>}
      </div>
      <div
        className="diagram-canvas"
        data-canvas-theme={display.theme ?? "light"}
        data-layout-editing={!!layout.edit}
        data-layout-pinned={!!layoutVariant}
        data-inspecting={!!selected && detailsVisible}
        data-narrow={narrowCanvas}
      >
        <div className="canvas-top-controls">
        <div className="canvas-caption">
          <ArchitectureSearch
            key={`${revision.id}-${narrowCanvas}`}
            services={services}
            provider={project.provider}
            revision={revision.number}
            ready={diagramReady}
            onOpenChange={onSearchOpenChange}
            onSelect={navigateToService}
          />
          {selected && (
            <>
              <Button
                variant="ghost"
                size="sm"
                className="canvas-details-toggle"
                aria-expanded={detailsVisible}
                aria-controls="service-details"
                onClick={() => setDetailsVisible((visible) => !visible)}
              >
                {detailsVisible ? "Hide details" : "Show details"}
              </Button>
              <IconButton
                label="Clear service selection"
                onClick={closeService}
              >
                <X aria-hidden="true" />
              </IconButton>
            </>
          )}
        </div>
        <div className="canvas-display-controls">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="canvas-appearance" aria-label={`Canvas settings, ${engine === "elk" ? "ELK Layered" : "Ostya"} renderer`}>
                <Settings2 aria-hidden="true" /><span>{engine === "elk" ? "ELK Layered" : "Ostya"}</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" data-canvas-settings-theme={display.theme}>
              <DropdownMenuLabel>Layout engine</DropdownMenuLabel>
              <DropdownMenuRadioGroup aria-label="Layout engine" value={engine} onValueChange={value => {
                if ((value === "elk" || value === "ostya") && value !== engine) changeDisplay({ engine: value });
              }}>
                <DropdownMenuRadioItem disabled={!!layout.edit || layout.planning || !!layout.preview} value="ostya">Ostya</DropdownMenuRadioItem>
                <DropdownMenuRadioItem disabled={!!layout.edit || layout.planning || !!layout.preview} value="elk">ELK Layered</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Canvas theme</DropdownMenuLabel>
              <DropdownMenuRadioGroup aria-label="Canvas theme" value={display.theme ?? "light"} onValueChange={value => {
                if (value === "light" || value === "dark") setDisplay(current => ({ ...current, theme: value }));
              }}>
                <DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <Select value={display.layout} onValueChange={(layout: DiagramDisplay["layout"]) => changeDisplay({ layout })} disabled={Boolean(layout.edit)||Boolean(layoutVariant&&!layout.automatic)}>
            <SelectTrigger size="sm" aria-label="Diagram layout" className="canvas-layout-select">
              <span className="text-muted-foreground">Layout</span>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="automatic">Automatic</SelectItem>
                <SelectItem value="horizontal">Horizontal</SelectItem>
                <SelectItem value="vertical">Vertical</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
          <Select value={display.spacing} onValueChange={(spacing: DiagramDisplay["spacing"]) => changeDisplay({ spacing })} disabled={Boolean(layout.edit)||Boolean(layoutVariant&&!layout.automatic)}>
            <SelectTrigger size="sm" aria-label="Diagram spacing" className="canvas-spacing-select">
              <span className="text-muted-foreground">Spacing</span>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="automatic">Automatic</SelectItem>
                <SelectItem value="compact">Compact</SelectItem>
                <SelectItem value="spacious">Spacious</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
          {hasAwsOperationalLinks(artwork) && (
            <Button variant={showOperationalLinks ? "secondary" : "outline"} size="sm" className="canvas-operational-links"
              aria-label="Operational links" aria-pressed={showOperationalLinks} disabled={Boolean(layout.edit)}
              title={showOperationalLinks ? "Hide operational links" : "Show operational links"}
              onClick={() => setShowOperations(visible => !visible)}>
              <GitBranch aria-hidden="true" />
              <span>Operational links</span>
            </Button>
          )}
          <div className="canvas-map-control">
            {diagramReady && rendered && scrollElement && !(selected && detailsVisible && narrowCanvas) && (
              <ArchitectureMinimap diagram={rendered} canvas={scrollElement} open={minimapOpen} onOpenChange={setMinimapOpen} />
            )}
          </div>
        </div>
        </div>
        <LayoutActions layout={layout} ask={embeddedSource ? undefined : ()=>{
          if(expanded){conversationHandoff.current=true;setExpanded(false);}
          onAskLayout?.(layout.selectionText);
        }}/>
        <div className="canvas-viewport">
          <DiagramCanvasViewport
          ref={attachScrollElement}
          aria-describedby="canvas-navigation-instructions"
          onPointerDown={startPanning}
          onPointerMove={movePan}
          onPointerUp={finishPanning}
          onPointerCancel={stopPanning}
          onLostPointerCapture={stopPanning}
          onFocusCapture={(event) => {
            const target = event.target;
            if (target.matches("button[data-service-id]:focus-visible"))
              target.scrollIntoView({ block: "nearest", inline: "nearest" });
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              stopPanning();
              if (selected) {
                event.stopPropagation();
                closeService();
              }
            }
            if (
              (event.key === "Enter" || event.key === " ") &&
              (event.target as Element).closest("[data-service-id]")
            )
              suppressServiceClick.current = false;
          }}
        >
          <DiagramCanvasStage artwork={rendered} scale={scale} inspectionRight={inspectionRight} inspectionBottom={inspectionBottom}>
            <ArchitectureImage referenceNodes={diagramReferences} onSelectReference={id=>{onEnterpriseReference?.(id);changeTab("enterprise")}}
              sources={sources}
              viewport={viewport}
              name={project.name}
              onRendered={receiveArtwork}
              displayed={rendered}
              editing={Boolean(layout.edit)}
              overlay={layout.edit?<LayoutOverlay layout={layout}/>:undefined}
              onLayout={applyZoomAnchor}
              scale={scale}
              services={services}
              selectedConnection={securityEdge?.revisionId===revision.id&&revision.architecture.design?.graph.edges[securityEdge.index]?{...revision.architecture.design.graph.edges[securityEdge.index],occurrence:revision.architecture.design.graph.edges.slice(0,securityEdge.index).filter(e=>e.from===revision.architecture.design!.graph.edges[securityEdge.index].from&&e.to===revision.architecture.design!.graph.edges[securityEdge.index].to).length}:undefined}
              selectedService={selected?.id}
              onSelectService={selectService}
            />
          </DiagramCanvasStage>
        </DiagramCanvasViewport>
          {selected && detailsVisible && diagramReady && (
            <ServiceInspector
              service={selected}
              project={project}
              revision={revision}
              historical={historical}
              pending={pending}
              onClose={closeService}
              onExplain={() => askService("explain")}
              onChange={() => askService("change")}
              onLatest={onLatest}
            />
          )}
        </div>
        <p id="canvas-navigation-instructions" className="sr-only">
          Select a service to inspect its details. Tab between services and
          press Enter or Space to select. Click and drag to pan. Use the mouse
          wheel to zoom around the pointer. Arrow keys scroll the focused
          canvas. Overview fits the whole design; Readable enlarges labels and
          lets you pan through the design. The zoom buttons are also available. On
          touchscreens, swipe to move around.
        </p>
        <p className="canvas-view-hint" role="status">
          {zoom === "overview"
            ? scale < 0.9 ? "Whole design. Choose Readable for larger labels." : "Whole design in view. Select a service for details."
            : `${zoom === "readable" ? "Readable size." : "Custom zoom."} ${narrowCanvas ? "Swipe" : "Drag"} to explore.`}
        </p>
        <div className="canvas-toolbar">
          <div className="zoom-controls">
            <IconButton
              label="Zoom out"
              onClick={() => zoomAt(Math.max(0.25, +(scale - 0.15).toFixed(2)))}
              disabled={scale <= 0.25}
            >
              <ZoomOut aria-hidden="true" />
            </IconButton>
            <span className="zoom-number" aria-label={`Diagram zoom ${Math.round(scale * 100)} percent`}>
              {Math.round(scale * 100)}%
            </span>
            <IconButton
              label="Zoom in"
              onClick={() => zoomAt(Math.min(3, +(scale + 0.15).toFixed(2)))}
              disabled={scale >= 3}
            >
              <ZoomIn aria-hidden="true" />
            </IconButton>
          </div>
          <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={typeof zoom === "string" ? zoom : ""} onValueChange={(mode) => { if (mode === "overview" || mode === "readable") resetZoom(mode); }} aria-label="Diagram viewing mode">
            <ToggleGroupItem value="overview" title="Fit the whole design in the canvas" disabled={!diagramReady}>Overview</ToggleGroupItem>
            <ToggleGroupItem value="readable" title="Enlarge labels; pan to explore the design" disabled={!diagramReady}>Readable</ToggleGroupItem>
          </ToggleGroup>
          <IconButton
            label={
              expanded ? "Close expanded architecture" : "Expand architecture"
            }
            onClick={toggleExpanded}
          >
            {expanded ? (
              <X aria-hidden="true" />
            ) : (
              <Maximize2 aria-hidden="true" />
            )}
          </IconButton>
        </div>
      </div>
      <div className="canvas-summary">
        <span><Network aria-hidden="true" />{services.length} services</span>
        <span><GitBranch aria-hidden="true" />{design ? `${design.graph.edges.length} connections` : multiZone ? "2 availability zones" : "1 availability zone"}</span>
        <span className="canvas-proposal"><ShieldCheck aria-hidden="true" />{embeddedSource ? "Saved Prowler evidence." : "Design proposal."} <span>{embeddedSource ? "Review proposed changes before implementation." : "Review before implementation."}</span></span>
      </div>
      </TabsContent></Tabs>
    </section>
  );
  if (!expanded) return canvas;
  return (
    <Dialog open={expanded} onOpenChange={setExpanded}>
      <DialogContent
        className="expanded-dialog"
        showCloseButton={false}
        onEscapeKeyDown={(event) => {
          if (searchOpen.current) {
            event.preventDefault();
            return;
          }
          if (selected) {
            event.preventDefault();
            closeService();
          }
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (conversationHandoff.current) return;
          requestAnimationFrame(() =>
            document
              .querySelector<HTMLElement>(
                'button[aria-label="Expand architecture"]',
              )
              ?.focus(),
          );
        }}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{project.name} architecture</DialogTitle>
          <DialogDescription>
            Expanded architecture image with zoom and export controls.
          </DialogDescription>
        </DialogHeader>
        {canvas}
      </DialogContent>
    </Dialog>
  );
}
