import type { ArchitectureDiagram } from "../../shared/infrastructure/diagrams.ts";
import type { collaborationTraffic, splitBatchTraffic } from "../../shared/aws-topology-traffic.ts";
import type { Box, Point } from "./aws-topology-routing.ts";

type Side = "left" | "right" | "top" | "bottom";
const sideIndex = { left: 0, right: 1, top: 2, bottom: 3 } as const;
type Port = { node: string; side: Side; point: Point };
type Route = { source: Port; target: Port; points: Point[] };
export type CollaborationTraffic = NonNullable<ReturnType<typeof collaborationTraffic>>;
export type SplitBatchTraffic = NonNullable<ReturnType<typeof splitBatchTraffic>>;

const centered = (index: number, count: number, gap: number) => (index - (count - 1) / 2) * gap;
const across = (from: Point, to: Point, x: number) => [{ x, y: from.y }, { x, y: to.y }];
const down = (from: Point, to: Point, y: number) => [{ x: from.x, y }, { x: to.x, y }];

function plannedConnections(graph: ArchitectureDiagram, anchors: ReadonlyMap<string, readonly Point[]>) {
  const routes = new Map<number, Route>();
  const port = (node: string, side: Side, offset = 0): Port => {
    const { x, y } = anchors.get(node)![sideIndex[side]];
    const vertical = side === "top" || side === "bottom";
    return { node, side, point: { x: x + (vertical ? offset : 0), y: y + (vertical ? 0 : offset) } };
  };
  function add(from: string, to: string, start: Side, end: Side, plan?: (index: number, count: number) =>
    { offsets?: [number,number]; turns?: (start: Point, end: Point) => Point[] }) {
    const matching = graph.edges.flatMap((edge, index) => edge.from === from && edge.to === to ? [index] : []);
    matching.forEach((edge, index) => {
      const { offsets, turns } = plan?.(index, matching.length) ?? {};
      const source = port(from, start, offsets?.[0]);
      const target = port(to, end, offsets?.[1]);
      const points = [source.point, ...(turns?.(source.point,target.point) ?? []), target.point];
      const simplified: Point[] = [];
      for (const point of points) {
        const before = simplified.at(-2), last = simplified.at(-1);
        if (last?.x === point.x && last.y === point.y) continue;
        if (before && last && (before.x === last.x && last.x === point.x || before.y === last.y && last.y === point.y))
          simplified.pop();
        simplified.push(point);
      }
      routes.set(edge, { source, target, points: simplified });
    });
  }
  return { add, port, routes };
}

/** Keep the existing routes whose segments clear the moved frame headings. */
export function clearPositionedRoutes(graph: ArchitectureDiagram, prior: readonly { id: string; points: Point[] }[],
  anchors: ReadonlyMap<string, readonly Point[]>, barriers: readonly Box[]) {
  const keep = new Map<number, Route>();
  const portAt = (node: string, point: Point) => {
    const sides = anchors.get(node);
    if (!sides) return undefined;
    const side = (Object.keys(sideIndex) as Side[]).find(side => {
      const anchor = sides[sideIndex[side]];
      return side === "top" || side === "bottom"
        ? anchor.y === point.y && Math.abs(anchor.x - point.x) <= 15
        : anchor.x === point.x && Math.abs(anchor.y - point.y) <= 15;
    });
    return side ? { node, side, point } : undefined;
  };
  for (const { id, points } of prior) {
    const index = Number(id.slice("edge-".length));
    const edge = graph.edges[index];
    const source = portAt(edge.from, points[0]), target = portAt(edge.to, points.at(-1)!);
    if (!source || !target) continue;
    const hits = points.slice(1).some((b, i) => {
      const a = points[i];
      return barriers.some(box => Math.min(a.x, b.x) < box.x + box.width + 4 && Math.max(a.x, b.x) > box.x - 4 &&
        Math.min(a.y, b.y) < box.y + box.height + 4 && Math.max(a.y, b.y) > box.y - 4);
    });
    if (!hits) keep.set(index, { source, target, points });
  }
  return keep;
}

export function collaborationConnections(graph: ArchitectureDiagram, traffic: CollaborationTraffic,
  anchors: ReadonlyMap<string, readonly Point[]>) {
  const { a, b, identity, api, resolver, table, bucket } = traffic;
  const { add, port, routes } = plannedConnections(graph, anchors);
  const belowClients = port(b, "bottom").point.y;
  const outerIdentityX = port(bucket, "left").point.x - 70;
  // Authentication follows the outside of the client and API paths.
  add(a, identity, "left", "top", () => ({ offsets: [11, 0], turns: (p,q) => [{ x:q.x, y:p.y }] }));
  add(a, bucket, "left", "top", () => ({ offsets: [-11, 0], turns: (p,q) => [{ x:q.x, y:p.y }] }));
  add(identity, a, "left", "top", () => ({
    offsets: [-12, 0],
    turns: (p,q) => [{ x:outerIdentityX, y:p.y }, { x:outerIdentityX, y:q.y-37 }, { x:q.x, y:q.y-37 }],
  }));
  add(b, identity, "bottom", "bottom", () => ({ turns: (p,q) => down(p,q,belowClients+31) }));
  add(identity, b, "left", "right", () => ({
    offsets: [12, 0],
    turns: (p,q) => [{ x:outerIdentityX+20, y:p.y }, { x:outerIdentityX+20, y:belowClients+68 },
      { x:q.x+68, y:belowClients+68 }, { x:q.x+68, y:q.y }],
  }));

  const returns = graph.edges.filter(edge => edge.from === api && edge.to === a).length;
  const invokes = graph.edges.filter(edge => edge.from === api && edge.to === resolver).length;
  const apiPort = (index: number) => centered(index, returns + invokes, 11);
  add(a, api, "bottom", "top", (i,n) => ({ offsets: [centered(i,n,12),centered(i,n,12)] }));
  add(api, a, "right", "right", (i,n) => ({
    offsets:[apiPort(i), -centered(i,n,12)],
    turns:(p,q) => across(p,q,p.x+55+i*42),
  }));
  add(api, resolver, "right", "left", (i,n) => ({
    offsets:[apiPort(returns+i), centered(i,n,11)],
    turns:(p,q) => across(p,q,(p.x+q.x)/2+centered(i,n,24)),
  }));
  add(resolver, table, "right", "left", (i,n) => ({ offsets:[centered(i,n,15),centered(i,n,15)] }));
  add(table, resolver, "top", "top", () => ({ turns: (p,q) => down(p,q,Math.min(p.y,q.y)-46) }));
  add(resolver, api, "bottom", "bottom", (i,n) => ({
    offsets:[centered(i,n,16),26-i*14],
    turns:(p,q) => down(p,q,Math.max(p.y,q.y)+56+i*38),
  }));
  add(b, api, "top", "bottom", (i,n) => {
    const offset = centered(i,n,12);
    return { offsets:[offset,port(b,"top",offset).point.x-port(api,"bottom").point.x] };
  });
  add(api, b, "left", "left", (i,n) => ({
    offsets:[-centered(i,n,15),centered(i,n,15)],
    turns:(p,q) => across(p,q,q.x-67-i*34),
  }));
  return routes;
}

export function splitBatchConnections(graph: ArchitectureDiagram, traffic: SplitBatchTraffic,
  anchors: ReadonlyMap<string, readonly Point[]>) {
  const { actor, api, workflow, lookup, queue, logs } = traffic;
  const { add, routes } = plannedConnections(graph, anchors);
  const acknowledgesWorkflow = graph.edges.some(edge => edge.from === workflow && edge.to === api);

  // Put requests on the level of the API. Receipts return across its top.
  add(actor, api, "right", "left", i => ({ offsets: [-15+i*15,-15+i*15] }));
  add(api, actor, "top", "top", i => ({
    offsets: [-15+i*15,15-i*15],
    turns: (p,q) => down(p,q,p.y-34-i*34),
  }));
  add(api, workflow, acknowledgesWorkflow ? "top" : "right", acknowledgesWorkflow ? "top" : "left",
    () => acknowledgesWorkflow ? { offsets: [15,-15], turns: (p,q) => down(p,q,p.y-38) } : {});
  add(workflow, api, "left", "right");

  // The status lookup fits beneath the entry point. Its forward and return
  // paths occupy the inside and outside of the workflow triangle.
  add(api, lookup, "bottom", "top");
  add(lookup, api, "left", "left", () => ({ offsets: [0,15], turns: (p,q) => across(p,q,q.x-53) }));
  add(lookup, workflow, "right", "bottom", () => ({ offsets: [0,-15], turns: (p,q) => [{ x:q.x, y:p.y }] }));
  add(workflow, lookup, "right", "bottom", () => ({
    offsets: [16,0],
    turns: (p,q) => [{ x:p.x+64, y:p.y }, { x:p.x+64, y:q.y+47 }, { x:q.x, y:q.y+47 }],
  }));
  add(workflow, queue, "right", "left", () => ({ offsets: [-15,-15] }));
  add(queue, workflow, "top", "top", () => ({ offsets: [0,15], turns: (p,q) => down(p,q,p.y-38) }));
  add(workflow, logs, "right", "top", () => ({ turns: (p,q) => [{ x:q.x, y:p.y }] }));
  if (traffic.gateway) {
    add(queue, traffic.worker, "bottom", "top");
    add(traffic.worker, traffic.gateway, "right", "left");
    add(traffic.gateway, traffic.result, "right", "left");
    add(traffic.worker, logs, "bottom", "right", () => ({ turns: (p,q) => [{ x:p.x, y:q.y }] }));
  }
  return routes;
}
