export type Point = { x: number; y: number };
export type Box = Point & { width: number; height: number };

const clearance = 8;
const sides = ["left", "right", "top", "bottom"] as const;
type PortPreference = { side: typeof sides[number]; offset?: number };
export type RoutePorts = { source?: PortPreference; target?: PortPreference };

function ports(box: Box) {
  const middleX = box.x + box.width / 2;
  const middleY = box.y + box.height / 2;
  return [
    { x: box.x - clearance, y: middleY },
    { x: box.x + box.width + clearance, y: middleY },
    { x: middleX, y: box.y - clearance },
    { x: middleX, y: box.y + box.height + clearance },
  ];
}

function anchor(point: Point, side: typeof sides[number]): Point {
  if (side === "left") return { ...point, x: point.x + clearance };
  if (side === "right") return { ...point, x: point.x - clearance };
  if (side === "top") return { ...point, y: point.y + clearance };
  return { ...point, y: point.y - clearance };
}

type Search = { key: number; score: number };
class Queue {
  private rows: Search[] = [];
  push(row: Search) {
    let index = this.rows.length;
    this.rows.push(row);
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (this.rows[parent].score <= row.score) break;
      this.rows[index] = this.rows[parent];
      index = parent;
    }
    this.rows[index] = row;
  }
  pop() {
    const first = this.rows[0];
    const last = this.rows.pop();
    if (!last || !this.rows.length) return first;
    let index = 0;
    while (index * 2 + 1 < this.rows.length) {
      let child = index * 2 + 1;
      if (this.rows[child + 1]?.score < this.rows[child].score) child++;
      if (last.score <= this.rows[child].score) break;
      this.rows[index] = this.rows[child];
      index = child;
    }
    this.rows[index] = last;
    return first;
  }
}

function simplify(points: Point[]) {
  const result: Point[] = [];
  for (const point of points) {
    const a = result.at(-2), b = result.at(-1);
    if (b?.x === point.x && b.y === point.y) continue;
    if (a && b && (a.x === b.x && b.x === point.x || a.y === b.y && b.y === point.y))
      result.pop();
    result.push(point);
  }
  return result;
}

/** Orthogonal routes run in the gaps between cards, with a cost for each turn. */
export function topologyRouter(boxes: readonly Box[], width: number, height: number, barriers: readonly Box[],
  captionBarriers: readonly Box[], { anchors, branchSources, separatePaths = false, lanePorts = false, reservedPorts, splitBatch = false, crossingCost, strictPortDirections = false }: {
    anchors: ReadonlyMap<Box, readonly Point[]>;
    branchSources: ReadonlySet<Box>;
    separatePaths?: boolean;
    lanePorts?: boolean;
    splitBatch?: boolean;
    crossingCost?: number;
    strictPortDirections?: boolean;
    reservedPorts?: readonly { box: Box; side: typeof sides[number]; direction: "incoming" | "outgoing" }[];
  }) {
  const obstacles = [...boxes, ...barriers];
  const pointsFor = (box: Box) => {
    const portsForIcon = anchors.get(box);
    if (!portsForIcon) return ports(box);
    return [
      { x: box.x - clearance, y: portsForIcon[0].y },
      { x: box.x + box.width + clearance, y: portsForIcon[1].y },
      { x: portsForIcon[2].x, y: box.y - clearance },
      { x: portsForIcon[3].x, y: box.y + box.height + clearance },
    ];
  };
  type Port = { side: number; offset: number; point: Point; tip: Point };
  const pins = new Map(boxes.map(box => [box, pointsFor(box).flatMap((point, side): Port[] => {
    const tip = anchors.get(box)?.[side] ?? anchor(point, sides[side]);
    const transverse = side < 2 ? "y" : "x";
    const room = (side < 2 ? box.height : box.width) / 2 - 8;
    const offset = lanePorts ? 15 : 10;
    return (separatePaths && room >= offset ? [0, -offset, offset] : [0]).map(offset => ({
      side, offset,
      point: { ...point, [transverse]: point[transverse] + offset },
      tip: { ...tip, [transverse]: tip[transverse] + offset },
    }));
  })]));
  const offsets = [...obstacles.flatMap(pointsFor), ...(separatePaths ? [...pins.values()].flat().map(pin => pin.point) : [])];
  function axes(values: number[]) {
    const sorted = [...new Set(values)].sort((a, b) => a - b);
    return separatePaths ? sorted.flatMap((value, index) => {
      const next = sorted[index + 1];
      return next - value >= 28 ? [value, (value + next) / 2] : [value];
    }) : sorted;
  }
  const xs = axes([4, width - 4, ...offsets.map(p => p.x)]);
  const ys = axes([4, height - 4, ...offsets.map(p => p.y)]);
  const points = ys.flatMap(y => xs.map(x => ({ x, y })));
  const neighbors: { id: number; distance: number; axis: number }[][] = points.map(() => []);
  const blocked = (a: Point, b: Point, boxes: readonly Box[]) => boxes.some(box =>
    Math.min(a.x, b.x) < box.x + box.width + 4 && Math.max(a.x, b.x) > box.x - 4 &&
    Math.min(a.y, b.y) < box.y + box.height + 4 && Math.max(a.y, b.y) > box.y - 4);
  function join(a: number, b: number, axis: number) {
    if (blocked(points[a], points[b], obstacles)) return;
    const distance = Math.abs(points[a].x - points[b].x) + Math.abs(points[a].y - points[b].y);
    neighbors[a].push({ id: b, distance, axis });
    neighbors[b].push({ id: a, distance, axis });
  }
  for (let y = 0; y < ys.length; y++) {
    for (let x = 0; x < xs.length; x++) {
      const i = y * xs.length + x;
      if (x > 0) join(i - 1, i, 0);
      if (y > 0) join(i - xs.length, i, 1);
    }
  }
  const idAt = (p: Point) => ys.indexOf(p.y) * xs.length + xs.indexOf(p.x);
  // A header or a neighbouring node can make a port inaccessible.
  const reachable = new Map([...pins].map(([box, ports]) => [
    box, ports.filter(port => neighbors[idAt(port.point)].length),
  ]));
  const availableSides = new Map([...reachable].map(([box, ports]) =>
    [box, new Set(ports.map(port => port.side))]));
  const leased = new Map<Box, Set<number>>();
  function reserve(box: Box, port: Port) {
    const set = leased.get(box) ?? new Set<number>();
    set.add(idAt(port.point));
    leased.set(box, set);
  }
  function eligiblePins(box: Box, relax: string) {
    const ports = reachable.get(box)!;
    const occupied = leased.get(box);
    if (!separatePaths || relax !== "none" || !occupied) return ports;
    const freeSides = new Set(ports.filter(port => !occupied.has(idAt(port.point))).map(port => port.side));
    return ports.filter(port => !freeSides.has(port.side) || !occupied.has(idAt(port.point)));
  }
  const occupied = new Map<string, Set<string>>();
  const straightThrough = new Uint8Array(points.length);
  const segment = (a: number, b: number) => a < b ? `${a}:${b}` : `${b}:${a}`;
  const usedPorts = new Map<Box, Map<Box, { source: number; target: number }>>();
  const incoming = new Map<Box, Set<number>>();
  const outgoing = new Map<Box, Set<number>>();
  function record(ports: Map<Box, Set<number>>, box: Box, side: number) {
    const used = ports.get(box) || new Set<number>();
    used.add(side);
    ports.set(box, used);
  }

  for (const port of reservedPorts ?? []) {
    record(port.direction === "incoming" ? incoming : outgoing, port.box, sides.indexOf(port.side));
  }

  return function route(from: Box, to: Box, primary: boolean, shared?: string, preference?: RoutePorts,
    relax: "none" | "ports" | "captions" = "none"): Point[] {
    const start = pointsFor(from);
    const end = pointsFor(to);
    function allowed(against: Map<Box, Set<number>>, withDirection: Map<Box, Set<number>>, box: Box, side: number) {
      const available = availableSides.get(box)!;
      if (!available.has(side)) return false;
      if (relax === "ports") return true;
      const occupied = against.get(box);
      const used = withDirection.get(box);
      return !occupied?.has(side) && (Boolean(occupied?.size) || !used || used.size < available.size - 1 || used.has(side));
    }
    const startAnchor = (side: number) => anchors.get(from)?.[side] ?? anchor(start[side], sides[side]);
    const endAnchor = (side: number) => anchors.get(to)?.[side] ?? anchor(end[side], sides[side]);
    const verticalGap = Math.max(to.y - from.y - from.height, from.y - to.y - to.height);
    const horizontalGap = Math.max(to.x - from.x - from.width, from.x - to.x - to.width);
    // A close, aligned return path can use its own ports without crossing
    // the diagram or hiding one arrow behind the other.
    const adjacent = start[2].x === end[2].x && verticalGap > 0 && verticalGap <= 72 ||
      start[0].y === end[0].y && horizontalGap > 0 && horizontalGap <= 112;
    const reverse = primary && adjacent && relax === "none" ? usedPorts.get(to)?.get(from) : undefined;
    function prefer(ports: Port[], hint?: PortPreference) {
      if (!hint) return ports;
      const matchingSide = ports.filter(port => sides[port.side] === hint.side);
      if (!matchingSide.length) return ports;
      const matchingOffset = matchingSide.find(port => port.offset === hint.offset);
      return matchingOffset ? [matchingOffset] : matchingSide;
    }
    const targets = eligiblePins(to, relax).filter(port => port.side !== reverse?.source && allowed(outgoing, incoming, to, port.side));
    const ends = new Map(prefer(targets, preference?.target).map(port => [idAt(port.point), port]));
    const goals = [...ends.keys()].map(index => points[index]);
    const scores = new Float64Array(points.length * 2).fill(Infinity);
    const preceding = new Int32Array(scores.length).fill(-1);
    const roots = new Map<number, Port>();
    const queue = new Queue();
    const estimate = (point: Point) => Math.min(...goals.map(p => Math.abs(p.x - point.x) + Math.abs(p.y - point.y)));
    const sources = eligiblePins(from, relax).filter(({ side }) => {
      const usedBranchSide = primary && relax === "none" && branchSources.has(from) && outgoing.get(from)?.has(side);
      return side !== reverse?.target && allowed(incoming, outgoing, from, side) && !usedBranchSide;
    });
    prefer(sources, preference?.source).forEach(port => {
      const { point, side } = port;
      const key = idAt(point) * 2 + (side >= 2 ? 1 : 0);
      const reuse = outgoing.get(from)?.has(side) && !shared ? 120 : 0;
      const score = (from === to ? 10 : side === 1 ? 0 : 6) + reuse;
      queue.push({ key, score: score + estimate(point) });
      scores[key] = score;
      roots.set(key, port);
    });
    for (let entry = queue.pop(); entry; entry = queue.pop()) {
      const key = entry.key;
      const current = key >> 1;
      if (entry.score > scores[key] + estimate(points[current])) continue;
      const finish = ends.get(current);
      if (finish !== undefined && (from !== to || preceding[key] !== -1)) {
        const route = [current];
        let cursor = key;
        while (preceding[cursor] !== -1) {
          const prior = preceding[cursor];
          if (primary) {
            const key = segment(prior >> 1, cursor >> 1);
            const owners = occupied.get(key) || new Set<string>();
            owners.add(shared || "");
            occupied.set(key, owners);
          }
          route.push(prior >> 1);
          cursor = prior;
        }
        if (primary) {
          for (let i = 1; i < route.length - 1; i++) {
            const before = points[route[i - 1]], after = points[route[i + 1]];
            if (before.y === after.y) straightThrough[route[i]] |= 1;
            if (before.x === after.x) straightThrough[route[i]] |= 2;
          }
        }
        const port = roots.get(cursor)!;
        const side = port.side;
        if (primary && adjacent) {
          if (!usedPorts.has(from)) usedPorts.set(from, new Map());
          usedPorts.get(from)!.set(to, { source: side, target: finish.side });
        }
        record(outgoing, from, side);
        record(incoming, to, finish.side);
        if (separatePaths) {
          reserve(from, port);
          reserve(to, finish);
        }
        return simplify([port.tip, ...route.reverse().map(i => points[i]), finish.tip]);
      }
      for (const next of neighbors[current]) {
        if (relax === "none" && captionBarriers.length && blocked(points[current], points[next.id], captionBarriers)) continue;
        const candidate = next.id * 2 + next.axis;
        const owners = primary ? occupied.get(segment(current, next.id)) : undefined;
        const crossing = primary && (key & 1) === next.axis &&
          (straightThrough[current] & (next.axis === 0 ? 2 : 1));
        const cost = scores[key] + next.distance + ((key & 1) === next.axis ? 0 : 24) +
          (crossing ? crossingCost ?? (splitBatch ? 1200 : lanePorts ? 820 : 400) : 0) +
          (owners && (!shared || owners.size > 1 || !owners.has(shared)) ?
            separatePaths ? (splitBatch ? 700 : 350) + next.distance * 2 : 60 : 0);
        if (cost >= scores[candidate]) continue;
        scores[candidate] = cost;
        preceding[candidate] = key;
        queue.push({ key: candidate, score: cost + estimate(points[next.id]) });
      }
    }
    if (relax === "none" && (separatePaths || reverse || captionBarriers.length || branchSources.has(from)))
      return route(from, to, primary, shared, preference, "captions");
    // A lane candidate that needs a conflicting side is discarded by the renderer.
    if (!lanePorts && !strictPortDirections && relax !== "ports") return route(from, to, primary, shared, preference, "ports");
    // A self-edge can be drawn around its card without entering other cards.
    if (from === to) {
      const [, right, top] = start;
      return [startAnchor(1), right, { x: right.x, y: top.y }, top, endAnchor(2)];
    }
    return [];
  };
}
