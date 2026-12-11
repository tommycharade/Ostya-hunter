import type { AwsTopology } from "./aws-topology.ts";
import type { ArchitectureDiagram } from "./infrastructure/diagrams.ts";

export type OrderPoint = { x: number; y: number };
type Side = "left" | "right" | "top" | "bottom";
type Direction = "LR" | "TB";
export type OrderIcon = OrderPoint & { width: number; height: number; labelBottom: number };

function exactlyOne<T>(values: readonly T[]) {
  return values.length === 1 ? values[0] : undefined;
}

/** Match the event fan-out and its recovery paths by endpoints and saved scope. */
export function awsOrderFlow(graph: ArchitectureDiagram, topology: AwsTopology) {
  const boundaries = new Map(topology.boundaries.map(frame => [frame.id, frame]));
  const placements = new Map(topology.placements.map(placement => [placement.nodeId, placement]));
  const boundary = (id: string) => boundaries.get(placements.get(id)?.boundaryId ?? "");
  const icon = new Map(graph.nodes.map(node => [node.id, node.icon]));
  const linked = (from: string, to: string) => graph.edges.some(edge => edge.from === from && edge.to === to);
  const targets = (from: string, key: string) => graph.nodes
    .filter(node => icon.get(node.id) === key && linked(from, node.id)).map(node => node.id);
  const api = exactlyOne(graph.nodes.filter(node => node.icon === "api-gateway").map(node => node.id));
  const intake = api && exactlyOne(targets(api, "lambda"));
  const bus = intake && exactlyOne(targets(intake, "eventbridge"));
  if (!api || !intake || !bus) return;
  const rules = targets(bus, "eventbridge");
  if (rules.length > 1) return;
  const rule = rules[0] ?? bus;
  const notify = exactlyOne(targets(rule, "lambda"));
  const queue = exactlyOne(targets(rule, "sqs"));
  const worker = queue && exactlyOne(targets(queue, "lambda"));
  const dlq = queue && exactlyOne(targets(queue, "sqs"));
  const store = worker && exactlyOne(targets(worker, "dynamodb"));
  if (!notify || !queue || !worker || !dlq || !store) return;

  const external = graph.nodes.filter(node => boundary(node.id)?.kind === "external").map(node => node.id);
  const client = exactlyOne(external.filter(id => linked(id, api)));
  const reviewer = exactlyOne(external.filter(id => linked(id, dlq)));
  const warehouse = exactlyOne(external.filter(id => linked(worker, id)));
  const region = boundary(api);
  if (!client || region?.kind !== "region" || !region.parentId ||
      [intake, bus, rule, notify, queue, worker, dlq, store].some(id => boundary(id)?.id !== region.id) ||
      external.some(id => boundary(id)?.id !== boundary(client)?.id)) return;

  const externalId = boundary(client)!.id;
  if (topology.boundaries.some(frame => ![region.id, region.parentId, externalId].includes(frame.id))) return;
  const distinct = [client, api, intake, bus, notify, queue, worker, store, dlq,
    ...(rule === bus ? [] : [rule]), ...(reviewer ? [reviewer] : []), ...(warehouse ? [warehouse] : [])];
  if (new Set(distinct).size !== graph.nodes.length || distinct.length !== graph.nodes.length) return;

  const allow = new Map<string, number>();
  const pairs: [string, string, number?][] = [
    [client, api], [api, client], [api, intake], [intake, api], [intake, bus], [bus, intake],
    [rule, notify], [rule, queue], [queue, worker], [worker, queue], [worker, store, 2], [queue, dlq], [dlq, queue],
    ...(rule !== bus ? [[bus, rule] as [string, string]] : []),
    ...(reviewer ? [[reviewer, dlq] as [string, string]] : []),
    ...(warehouse ? [[worker, warehouse] as [string, string]] : []),
  ];
  for (const [from, to, count = 1] of pairs) allow.set(from + "/" + to, count);
  for (const { from, to } of graph.edges) {
    const key = from + "/" + to;
    const remaining = allow.get(key) ?? 0;
    if (!remaining) return;
    allow.set(key, remaining - 1);
  }
  return { client, api, intake, bus, rule, notify, queue, worker, store, dlq, reviewer, warehouse,
    region: region.id, account: region.parentId, external: externalId };
}

export type AwsOrderFlow = NonNullable<ReturnType<typeof awsOrderFlow>>;

function orderFlowCenters(flow: AwsOrderFlow, direction: Direction, spacious: boolean) {
  const horizontal = direction === "LR";
  const stride = (horizontal ? 207 : 166) + (spacious ? 18 : 0);
  const entry = horizontal ? 338 : 290;
  const intake = 148, fulfilment = horizontal ? 405 : 420;
  const slots: [string, number, number][] = [
    [flow.client, 100, intake],
    [flow.api, entry, intake],
    [flow.intake, entry + stride, intake],
    [flow.bus, entry + 2 * stride, intake],
    [flow.notify, entry + 4 * stride, intake],
    [flow.dlq, entry + stride, fulfilment],
    [flow.queue, entry + 2 * stride, fulfilment],
    [flow.worker, entry + 3 * stride, fulfilment],
    [flow.store, entry + 4 * stride, fulfilment],
  ];
  if (flow.rule !== flow.bus) slots.push([flow.rule, entry + 3 * stride, intake]);
  if (flow.reviewer) slots.push([flow.reviewer, 100, fulfilment]);
  if (flow.warehouse) slots.push([flow.warehouse, 100, fulfilment + 192]);
  return new Map(slots.map(([id, u, v]) => [id, horizontal ? { x:u, y:v } : { x:v, y:u }]));
}

type OrderBox = OrderPoint & { width: number; height: number };
type OrderCard = OrderBox & { id: string; iconSize?: number };

/** Position the same two lanes on either axis. Card artwork remains upright. */
export function orderFlowLayout<T extends OrderCard>(flow: AwsOrderFlow, direction: Direction, spacious: boolean,
  card: (id: string) => T, legend = false) {
  const centers = orderFlowCenters(flow, direction, spacious);
  const horizontal = direction === "LR";
  const cards = [...centers].map(([id, point]) => {
    const item = card(id);
    return { ...item, x: point.x - item.width / 2, y: point.y - 4 - (item.iconSize ?? 44) / 2 };
  });
  function boxed(id: string, rows: readonly OrderBox[], top: number, side: number) {
    const x = Math.min(...rows.map(row => row.x)) - side;
    const y = Math.min(...rows.map(row => row.y)) - top;
    const right = Math.max(...rows.map(row => row.x + row.width)) + side;
    const bottom = Math.max(...rows.map(row => row.y + row.height)) + 34;
    return { id, x, y, width:right - x, height:bottom - y };
  }
  const external = new Set([flow.client, flow.reviewer, flow.warehouse]);
  const actors = boxed(flow.external, cards.filter(node => external.has(node.id)), horizontal ? 90 : 40, 16);
  const region = boxed(flow.region, cards.filter(node => !external.has(node.id)), horizontal ? 92 : 42, horizontal ? 18 : 52);
  const cloud = boxed(flow.account, [region], 37, 12);
  cloud.height -= 22;
  const frames = [cloud, region, actors];
  const dx = 24 - Math.min(...frames.map(frame => frame.x));
  const dy = (legend ? 62 : 20) - Math.min(...frames.map(frame => frame.y));
  const width = Math.max(...frames.map(frame => frame.x + frame.width)) + dx + 44;
  const height = Math.max(...frames.map(frame => frame.y + frame.height)) + dy + 22;
  const shift = <B extends OrderBox>(box: B) => ({ ...box, x: box.x + dx, y: box.y + dy });
  return { width, height, frames: frames.map(shift), cards: cards.map(shift) };
}

export function orderFlowCaption(flow: AwsOrderFlow, edge: ArchitectureDiagram["edges"][number], label: string) {
  return edge.from === flow.api && edge.to === flow.client && /\b202\b/.test(edge.label)
    ? "HTTP 202" : label;
}

/** Preserve the saved edge inventory. Return paths alternate sides at each
 * intake service, and separate the queue's failure and replay lanes. */
export function orderFlowRoutes(graph: ArchitectureDiagram, flow: AwsOrderFlow, direction: Direction,
  icons: ReadonlyMap<string, OrderIcon>) {
  const horizontal = direction === "LR";
  const exchange = ({ x, y }: OrderPoint) => horizontal ? { x, y } : { x:y, y:x };
  const rotate = { left: "top", right: "bottom", top: "left", bottom: "right" } as const;
  type Turns = (a: OrderPoint, b: OrderPoint) => OrderPoint[];
  const sidePoint = (id: string, side: Side, offset: number) => {
    const icon = icons.get(id)!;
    const x = icon.x + icon.width / 2, y = icon.y + icon.height / 2;
    const actual = horizontal ? side : rotate[side];
    const point = actual === "left" ? { x:icon.x, y:y + offset } :
      actual === "right" ? { x:icon.x + icon.width, y:y + offset } :
      actual === "top" ? { x:x + offset, y:icon.y } : { x:x + offset, y:icon.labelBottom };
    return exchange(point);
  };
  const lanes = new Map<number, OrderPoint[]>();
  const offsetLane = (side: "top" | "bottom", distance: number): Turns => (a, b) => {
    const y = side === "top" ? Math.min(a.y, b.y) - distance : Math.max(a.y, b.y) + distance;
    return [{ x:a.x, y }, { x:b.x, y }];
  };
  function connect(from: string, to: string, out: Side, into: Side,
    turns?: Turns, offsets?: [number, number]) {
    const edges = graph.edges.flatMap((edge, index) => edge.from === from && edge.to === to ? [index] : []);
    for (const [i, index] of edges.entries()) {
      const spacing = (i - (edges.length - 1) / 2) * 20;
      const a = sidePoint(from, out, offsets?.[0] ?? spacing);
      const b = sidePoint(to, into, offsets?.[1] ?? spacing);
      const points = [a, ...(turns?.(a, b) ?? []), b].map(exchange);
      const simplified: OrderPoint[] = [];
      for (const point of points) {
        const before = simplified.at(-2), last = simplified.at(-1);
        if (last?.x === point.x && last.y === point.y) continue;
        if (before && last && (before.x === last.x && last.x === point.x ||
            before.y === last.y && last.y === point.y)) simplified.pop();
        simplified.push(point);
      }
      lanes.set(index, simplified);
    }
  }
  const { client, api, intake, bus, rule, notify, queue, worker, store, dlq, reviewer, warehouse } = flow;
  connect(client, api, "right", "left");
  connect(api, intake, "right", "left");
  connect(intake, bus, "right", "left");
  connect(api, client, "top", "top", offsetLane("top", horizontal ? 48 : 58));
  connect(intake, api, "bottom", "bottom", offsetLane("bottom", 45));
  connect(bus, intake, "top", "top", offsetLane("top", 48));
  if (bus !== rule) connect(bus, rule, "right", "left");
  connect(rule, notify, "right", "left");
  connect(rule, queue, "bottom", "top", (a, b) => {
    const y = (a.y + b.y) / 2;
    return [{ x:a.x, y }, { x:b.x, y }];
  }, [0, 12]);
  connect(queue, worker, "right", "left");
  connect(worker, store, "right", "left");
  connect(worker, queue, "bottom", "bottom", offsetLane("bottom", 51), [-12, 0]);
  connect(queue, dlq, "left", "right");
  connect(dlq, queue, "top", "top", offsetLane("top", 50), [0, -12]);
  if (reviewer) connect(reviewer, dlq, "right", "left");
  if (warehouse) connect(worker, warehouse, "bottom", "top", (a, b) =>
    [{ x:a.x, y:b.y - 42 }, { x:b.x, y:b.y - 42 }], [12, 0]);
  return lanes;
}
