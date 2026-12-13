import { getDiagramFocus } from "./diagram-focus";
import type { ServiceId } from "./service-details";

export function focusDiagram(svg: string, selected: ServiceId,connection?:{from:string;to:string;occurrence:number}, keepContext = false) {
  const document = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = document.documentElement;
  const nodes = [
    ...root.querySelectorAll<SVGGElement>("g.node, g.image-shape, g[data-topology-node]"),
  ].flatMap((element) => {
    const topologyId = element.dataset.topologyNode;
    if (topologyId) return [{ id: topologyId, renderedId: topologyId, element }];
    const renderedId = element.id.match(/-flowchart-([^-]+)-\d+$/)?.[1];
    const id = renderedId?.startsWith("n_") ? renderedId.slice(2) : renderedId;
    return id && renderedId ? [{ id, renderedId, element }] : [];
  });
  const edges = [
    ...root.querySelectorAll<SVGPathElement>("path.flowchart-link"),
  ].flatMap((element) => {
    const id = element.getAttribute("data-id");
    const { from, to } = element.dataset;
    const explicit=element.dataset.layoutEdge?.match(/^e(\d+)$/)?.[1];
    const topology=element.id.match(/^edge-(\d+)$/)?.[1];
    const graphIndex=explicit??topology;
    if (id && from && to) return [{ id, from, to, element, graphIndex:graphIndex===undefined?undefined:Number(graphIndex) }];
    const endpoints = [...nodes, { id: "apps", renderedId: "apps" }, { id: "data", renderedId: "data" }];
    const pair = id && endpoints.flatMap(from => endpoints.map(to => ({ from, to }))).find(({from, to}) => new RegExp(`^L_${from.renderedId}_${to.renderedId}_\\d+$`).test(id));
    return id && pair ? [{ id, from: pair.from.id, to: pair.to.id, element }] : [];
  });
  const focus = getDiagramFocus(
    selected,
    nodes.map((node) => node.id),
    edges,
    connection,
  );
  if (!focus) return null;
  const color = root.getAttribute("data-canvas-theme") === "dark" ? "#c1abff" : "#7560cf";
  const setOpacity = (element: SVGElement, active: boolean) => {
    element.style.setProperty("opacity", active ? "1" : "0.22", "important");
  };
  for (const { id, element } of nodes) {
    const active = focus.nodes.has(id);
    if (!keepContext) setOpacity(element, active);
    element.dataset.focusNode =
      id === selected ? "selected" : active ? "connected" : "dimmed";
  }
  // Containers are siblings of services in Mermaid's SVG, so fading them does
  // not fade the highlighted icons, text or connectors nested in other groups.
  if (!keepContext) root.querySelectorAll<SVGGElement>("g.cluster").forEach((element) => {
    element.style.setProperty("opacity", "0.3", "important");
  });
  for (const { id, element } of edges) {
    const active = focus.edges.has(id);
    setOpacity(element, active);
    element.dataset.focusEdge = active ? "connected" : "dimmed";
    if (!active) continue;
    element.style.setProperty("stroke", color, "important");
    element.style.setProperty("stroke-width", "2.5px", "important");
    element.setAttribute("vector-effect", "non-scaling-stroke");
    // Clone markers so only the selected paths get violet arrowheads.
    for (const attribute of ["marker-start", "marker-end"]) {
      const markerId = element
        .getAttribute(attribute)
        ?.match(/#([^)]*)\)/)?.[1];
      const marker = markerId && document.getElementById(markerId);
      if (!marker) continue;
      const cloneId = `${markerId}-focus`;
      if (!document.getElementById(cloneId)) {
        const clone = marker.cloneNode(true) as SVGElement;
        clone.id = cloneId;
        clone
          .querySelectorAll<SVGElement>("path, polygon, circle")
          .forEach((shape) => {
            shape.style.setProperty("fill", color, "important");
            shape.style.setProperty("stroke", color, "important");
          });
        marker.parentElement?.append(clone);
      }
      element.setAttribute(attribute, `url(#${cloneId})`);
    }
  }
  root.querySelectorAll<SVGGElement>("g.edgeLabel").forEach((element) => {
    const id = element.querySelector("[data-id]")?.getAttribute("data-id");
    const related = element.dataset.relatedEdges?.split(" ") || [];
    const active = (!!id && focus.edges.has(id)) || related.some(edgeId => focus.edges.has(edgeId));
    setOpacity(element, active);
    if (active)
      element
        .querySelectorAll<SVGTextElement>("text")
        .forEach((text) => text.style.setProperty("fill", color, "important"));
  });
  const focusedSvg = new XMLSerializer().serializeToString(root);
  return {
    url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(focusedSvg)}`,
    nodes: focus.nodes,
  };
}
