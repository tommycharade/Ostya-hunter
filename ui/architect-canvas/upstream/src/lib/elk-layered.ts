import type { ELK, ElkExtendedEdge, ElkNode, ElkPoint, ElkPort, LayoutOptions } from "elkjs/lib/elk-api";
import type { Box, Point } from "./aws-topology-routing.ts";

export type Direction = "DOWN" | "RIGHT";
export type Side = "NORTH" | "SOUTH" | "EAST" | "WEST";
export type Glyph = { id: string; width: number; height: number; icon?: Box; parent?: string };
export type Positions = {
  cards: Map<string, Box>;
  frames: Map<string, Box>;
  routes: Map<number, Point[]>;
  width: number;
  height: number;
};

export function layered(direction: Direction, spacing: number, layer: number, edgeGap = 8): LayoutOptions {
  return {
    "elk.algorithm": "layered",
    "elk.direction": direction,
    "elk.hierarchyHandling": "INCLUDE_CHILDREN",
    "elk.edgeRouting": "ORTHOGONAL",
    "elk.json.edgeCoords": "ROOT",
    "elk.randomSeed": "1",
    "elk.layered.mergeEdges": "false",
    "elk.layered.mergeHierarchyEdges": "false",
    "elk.layered.cycleBreaking.strategy": "GREEDY",
    "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
    "elk.spacing.baseValue": "8",
    "elk.spacing.nodeNode": String(spacing),
    "elk.layered.spacing.nodeNodeBetweenLayers": String(layer),
    "elk.spacing.edgeEdge": String(edgeGap),
    "elk.layered.spacing.edgeEdgeBetweenLayers": String(edgeGap),
    "elk.spacing.edgeNode": "12",
    "elk.layered.spacing.edgeNodeBetweenLayers": "9",
  };
}

export function compound(
  id: string,
  children: ElkNode[],
  options: LayoutOptions,
  top: number,
  horizontal: number,
  bottom = horizontal,
): ElkNode {
  return {
    id,
    children,
    layoutOptions: {
      ...options,
      "elk.padding": `[top=${top},bottom=${bottom},left=${horizontal},right=${horizontal}]`,
    },
  };
}

export function link(index: number, from: string, to: string): ElkExtendedEdge {
  return { id: "edge-" + index, sources: [from], targets: [to] };
}

export function locations(root: ElkNode) {
  const values = new Map<string, Box & { node: ElkNode }>();
  function visit(node: ElkNode, left: number, top: number) {
    const x = left + (node.x ?? 0),
      y = top + (node.y ?? 0);
    values.set(node.id, { x, y, width: node.width!, height: node.height!, node });
    node.children?.forEach((child) => visit(child, x, y));
  }
  visit(root, 0, 0);
  return values;
}

export function route(root: ElkNode, index: number, reverse = false): Point[] {
  const sections = root.edges?.find((edge) => edge.id === "edge-" + index)?.sections;
  if (sections?.length !== 1) throw new Error("ELK could not route a diagram connection.");
  const part = sections[0];
  const points = [part.startPoint, ...(part.bendPoints ?? []), part.endPoint].map(({ x, y }) => ({ x, y }));
  return reverse ? points.reverse() : points;
}

export const portId = (id: string, index: number) => id + "--" + index;

export function port(glyph: Glyph, index: number, side: Side, slot: number, count: number): ElkPort {
  const icon = glyph.icon ?? { x: 0, y: 0, width: glyph.width, height: glyph.height };
  const vertical = side === "EAST" || side === "WEST";
  const across = vertical ? icon.height : icon.width;
  // ELK spaces parallel hierarchy ports ten units apart. Match that pitch on the icon
  // so a bundle can cross a boundary without picking up short horizontal doglegs.
  const pitch = count >= 4 ? Math.min(10, (across - 6) / (count - 1)) : across / (count + 1);
  const offset = across / 2 + (slot - (count - 1) / 2) * pitch;
  const x = vertical ? icon.x + (side === "WEST" ? 0 : icon.width) : icon.x + offset;
  const y = vertical ? icon.y + offset : side === "NORTH" ? icon.y : glyph.height;
  return positionedPort(portId(glyph.id, index), side, x, y, glyph);
}

export function positionedPort(
  id: string,
  side: Side,
  x: number,
  y: number,
  box: Pick<Box, "width" | "height">,
): ElkPort {
  const inset = { NORTH: y, SOUTH: box.height - y, EAST: box.width - x, WEST: x }[side];
  return {
    id,
    width: 0,
    height: 0,
    x,
    y,
    layoutOptions: { "elk.port.side": side, "elk.port.borderOffset": String(-inset) },
  };
}

export function fixPorts(node: ElkNode, ports: ElkPort[]) {
  node.ports = ports;
  node.layoutOptions = { ...node.layoutOptions, "elk.portConstraints": "FIXED_POS" };
}

function closestSide(p: ElkPoint, box: Box): Side {
  const distances = {
    WEST: Math.abs(p.x - box.x),
    EAST: Math.abs(p.x - box.x - box.width),
    NORTH: Math.abs(p.y - box.y),
    SOUTH: Math.abs(p.y - box.y - box.height),
  };
  return (Object.keys(distances) as Side[]).reduce((a, b) => (distances[b] < distances[a] ? b : a));
}

/** Let ELK pick a side and ordering, then reroute against ports on the actual icon artwork. */
export async function layoutIconPorts(engine: ELK, graph: ElkNode, glyphs: Map<string, Glyph>) {
  const first = await engine.layout(structuredClone(graph));
  const placed = locations(first),
    input = locations(graph);
  const contacts = new Map<
    string,
    { edge: ElkExtendedEdge; field: "sources" | "targets"; index: number; side: Side; along: number }[]
  >();
  for (const edge of graph.edges ?? []) {
    const index = Number(edge.id.slice(5)),
      path = route(first, index);
    if (edge.sources[0] === edge.targets[0]) continue; // distinct ports on self-loops are solver-owned
    for (const field of ["sources", "targets"] as const) {
      const id = edge[field][0];
      if (!glyphs.get(id)?.icon) continue;
      const p = field === "sources" ? path[0] : path.at(-1)!;
      const side = closestSide(p, placed.get(id)!);
      const entries = contacts.get(id) ?? [];
      entries.push({ edge, field, index, side, along: side === "EAST" || side === "WEST" ? p.y : p.x });
      contacts.set(id, entries);
    }
  }
  for (const [id, entries] of contacts) {
    const ports: ElkPort[] = [];
    for (const side of ["WEST", "EAST", "NORTH", "SOUTH"] as const) {
      const ordered = entries.filter((e) => e.side === side).sort((a, b) => a.along - b.along);
      ordered.forEach((e, i) => {
        const p = port(glyphs.get(id)!, e.index, side, i, ordered.length);
        ports.push(p);
        e.edge[e.field] = [p.id];
      });
    }
    fixPorts(input.get(id)!.node, ports);
  }
  return engine.layout(graph);
}

/** Remove redundant section junctions without changing the polyline. */
export function orthogonalPoints(points: Point[]) {
  const result: Point[] = [];
  for (const point of points) {
    const p = { x: Math.round(point.x * 10000) / 10000, y: Math.round(point.y * 10000) / 10000 };
    const a = result.at(-1),
      b = result.at(-2);
    if (a && a.x === p.x && a.y === p.y) continue;
    if (b && a && ((b.x === a.x && a.x === p.x) || (b.y === a.y && a.y === p.y))) result.pop();
    result.push(p);
  }
  return result;
}
