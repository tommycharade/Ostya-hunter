import {
  canonicalLayoutJson, emptyLayout, LayoutFailure, layoutDraftSchema, layoutLimit, layoutOperationSchema, layoutPoint,
  layoutNumber, sideSchema,
} from "./diagram-layout.ts";
import type {
  LayoutBox, LayoutDraft, LayoutEdge, LayoutGeometryEvidence, LayoutNode, LayoutObstacle, LayoutOperation, LayoutPoint, LayoutScene, LayoutSegment, LayoutSide,
} from "./diagram-layout.ts";

const stubLength = 12;
const gap = 3;
const normals: Record<LayoutSide, LayoutPoint> = {
  top: { x: 0, y: -1 }, right: { x: 1, y: 0 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 },
};
const add = (a: LayoutPoint, b: LayoutPoint) => layoutPoint({ x: a.x + b.x, y: a.y + b.y });
const translate = (b: LayoutBox, by: LayoutPoint) => ({ ...b, ...add(b, by) });
const distance = (a: LayoutPoint, b: LayoutPoint) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const same = (a: LayoutPoint, b: LayoutPoint) => distance(a, b) < .015;
const right = (b: LayoutBox) => b.x + b.width;
const bottom = (b: LayoutBox) => b.y + b.height;
const inside = (outer: LayoutBox, inner: LayoutBox) =>
  inner.x >= outer.x - .015 && inner.y >= outer.y - .015 && right(inner) <= right(outer) + .015 && bottom(inner) <= bottom(outer) + .015;
const overlap = (a: LayoutBox, b: LayoutBox) =>
  a.x < right(b) && right(a) > b.x && a.y < bottom(b) && bottom(a) > b.y;
const padded = (b: LayoutBox, n: number): LayoutBox => ({ x: b.x - n, y: b.y - n, width: b.width + 2 * n, height: b.height + 2 * n });
const midpoint = (b: LayoutBox) => layoutPoint({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

export function layoutPort(node: LayoutNode, side: LayoutSide): LayoutPoint {
  const { x, y, width, height } = node.outline;
  const normal = normals[side];
  return node.attachment?.[side] ?? layoutPoint({ x: x + width * (normal.x + 1) / 2, y: y + height * (normal.y + 1) / 2 });
}

export function nearestLayoutSide(outline: LayoutBox, p: LayoutPoint): LayoutSide {
  const center = midpoint(outline);
  const horizontal = (p.x - center.x) / outline.width;
  const vertical = (p.y - center.y) / outline.height;
  return Math.abs(horizontal) > Math.abs(vertical) ? horizontal < 0 ? "left" : "right" : vertical < 0 ? "top" : "bottom";
}

function outside(port: LayoutEdge["source"]) {
  const n = normals[port.side];
  return add(port.point, { x: n.x * stubLength, y: n.y * stubLength });
}

export function pathPoints(path: readonly LayoutSegment[], curveSteps = 10): LayoutPoint[] {
  const points: LayoutPoint[] = [];
  for (const segment of path) {
    const start = points.at(-1);
    if (start && (segment.type === "Q" || segment.type === "C")) {
      for (let i = 1; i < curveSteps; i++) {
        const t = i / curveSteps, s = 1 - t;
        const weights = segment.type === "Q" ? [s*s, 2*s*t, t*t] : [s*s*s, 3*s*s*t, 3*s*t*t, t*t*t];
        const controls = segment.type === "Q" ? [start, segment.control, segment.end] : [start, segment.first, segment.second, segment.end];
        points.push(controls.reduce((p, c, j) => ({ x: p.x + c.x * weights[j], y: p.y + c.y * weights[j] }), { x: 0, y: 0 }));
      }
    }
    points.push(segment.end);
  }
  return points;
}

function intersectsBox(a: LayoutPoint, b: LayoutPoint, box: LayoutBox) {
  // Strictly interior contact counts as a collision. An orthogonal channel
  // lying on an expanded box boundary is admissible.
  let min = 0, max = 1;
  for (const [start, delta, low, high] of [
    [a.x, b.x - a.x, box.x + .001, right(box) - .001],
    [a.y, b.y - a.y, box.y + .001, bottom(box) - .001],
  ]) {
    if (Math.abs(delta) < .0001) {
      if (start < low || start > high) return false;
    } else {
      const lower = (low - start) / delta, upper = (high - start) / delta;
      min = Math.max(min, Math.min(lower, upper));
      max = Math.min(max, Math.max(lower, upper));
      if (max < min) return false;
    }
  }
  return true;
}
const through = (points: readonly LayoutPoint[], box: LayoutBox) =>
  points.slice(1).some((p, index) => intersectsBox(points[index], p, box));

function simplify(points: readonly LayoutPoint[]) {
  const result: LayoutPoint[] = [];
  for (const p of points) {
    const a = result.at(-2), b = result.at(-1);
    if (b && same(b, p)) continue;
    if (a && b && Math.abs(distance(a, b) + distance(b, p) - distance(a, p)) < .015 &&
        (a.x === b.x && b.x === p.x || a.y === b.y && b.y === p.y)) result.pop();
    result.push(layoutPoint(p));
  }
  return result;
}

class SearchQueue {
  private heap: { index: number; score: number }[] = [];
  push(item: { index: number; score: number }) {
    let i = this.heap.length;
    while (i && this.heap[(i - 1) >> 1].score > item.score) {
      this.heap[i] = this.heap[(i - 1) >> 1];
      i = (i - 1) >> 1;
    }
    this.heap[i] = item;
  }
  pop() {
    const first = this.heap[0], last = this.heap.pop();
    if (!last || !this.heap.length) return first;
    let i = 0;
    while (2 * i + 1 < this.heap.length) {
      let child = 2 * i + 1;
      if (this.heap[child + 1]?.score < this.heap[child].score) child++;
      if (this.heap[child].score >= last.score) break;
      this.heap[i] = this.heap[child];
      i = child;
    }
    this.heap[i] = last;
    return first;
  }
}

type Work = { remaining: number };
function spend(work: Work, amount = 1) {
  work.remaining -= amount;
  if (work.remaining < 0) throw new LayoutFailure("workLimit", "There are too many obstacles to route this safely. Try a shorter edit.");
}

function directionChanges(points: readonly LayoutPoint[]) {
  return points.slice(2).filter((p, i) => (points[i].x === points[i + 1].x) !== (points[i + 1].x === p.x)).length;
}

function leg(a: LayoutPoint, b: LayoutPoint, boxes: readonly LayoutBox[], bounds: LayoutBox, work: Work) {
  if (!inside(bounds, { ...a, width: 0, height: 0 }) || !inside(bounds, { ...b, width: 0, height: 0 })) return [];
  if (same(a,b)) return boxes.some(box=>intersectsBox(a,b,box))?[]:[[a]];
  const direct = [simplify([a, { x: b.x, y: a.y }, b]), simplify([a, { x: a.x, y: b.y }, b])];
  const simple = direct.filter(points => !boxes.some(box => through(points, box)));
  if (simple.length) return a.x===b.x||a.y===b.y ? simple.slice(0,1) : simple;
  for (const width of [72, 210, Math.max(bounds.width, bounds.height)]) {
    const hull = padded({ x: Math.min(a.x,b.x), y: Math.min(a.y,b.y), width: Math.abs(a.x-b.x), height: Math.abs(a.y-b.y) }, width);
    const obstacles = boxes.filter(box => overlap(hull, box));
    const grid = (values: number[], low: number, high: number) =>
      [...new Set(values.map(layoutNumber).filter(v => v >= low && v <= high))].sort((a, b) => a - b);
    const xs = grid([a.x, b.x, bounds.x, right(bounds), ...obstacles.flatMap(x => [x.x, right(x)])], bounds.x, right(bounds));
    const ys = grid([a.y, b.y, bounds.y, bottom(bounds), ...obstacles.flatMap(y => [y.y, bottom(y)])], bounds.y, bottom(bounds));
    if (xs.length * ys.length > 30_000) continue;
    spend(work, xs.length * ys.length);
    const point = (index: number) => ({ x: xs[index % xs.length], y: ys[Math.floor(index / xs.length)] });
    const id = (p: LayoutPoint) => ys.indexOf(p.y) * xs.length + xs.indexOf(p.x);
    const start = id(a), goal = id(b);
    const scores = new Float64Array(xs.length*ys.length*2).fill(Infinity);
    const previous = new Int32Array(scores.length).fill(-1);
    const queue = new SearchQueue();
    for (const axis of [0, 1]) {
      scores[start * 2 + axis] = 0;
      queue.push({ index: start * 2 + axis, score: distance(a,b) });
    }
    for (let item = queue.pop(); item; item = queue.pop()) {
      const index = item.index, cell = index >> 1, p = point(cell);
      if (item.score > scores[index] + distance(p,b)) continue;
      spend(work);
      if (cell === goal) {
        const points: LayoutPoint[] = [];
        for (let cursor = index; cursor >= 0; cursor = previous[cursor]) points.push(point(cursor >> 1));
        const route = simplify(points.reverse());
        if (!boxes.some(box => through(route, box))) return [route];
        break;
      }
      const x = cell % xs.length, y = Math.floor(cell / xs.length);
      const neighbors = [
        x > 0 ? cell - 1 : -1, x + 1 < xs.length ? cell + 1 : -1,
        y > 0 ? cell - xs.length : -1, y + 1 < ys.length ? cell + xs.length : -1,
      ];
      for (let i = 0; i < neighbors.length; i++) {
        if (neighbors[i] < 0) continue;
        const axis = Number(i >= 2), next = neighbors[i] * 2 + axis, q = point(neighbors[i]);
        const score = scores[index] + distance(p,q) + ((index & 1) === axis ? 0 : 16);
        if (score >= scores[next] || obstacles.some(box => intersectsBox(p,q,box))) continue;
        previous[next] = index;
        scores[next] = score;
        queue.push({ index: next, score: score + distance(q,b) });
      }
    }
  }
  return [];
}

function routeLength(points:readonly LayoutPoint[]) {
  return points.slice(1).reduce((sum,p,i)=>sum+distance(p,points[i]),0);
}

function doublesBack(points:readonly LayoutPoint[]) {
  return points.slice(2).some((c,i)=>{
    const a=points[i],b=points[i+1];
    return a.x===b.x&&b.x===c.x&&(b.y-a.y)*(c.y-b.y)<0 ||
      a.y===b.y&&b.y===c.y&&(b.x-a.x)*(c.x-b.x)<0;
  });
}
const routeScore=(points:LayoutPoint[])=>routeLength(points)+directionChanges(points)*12;

export function crossesRelativeSide(points: readonly LayoutPoint[], obstacle: LayoutBox, side: LayoutSide, clearance: number) {
  return points.slice(1).some((b, i) => {
    const a = points[i];
    if (side === "top" || side === "bottom")
      return a.y === b.y && Math.min(a.x,b.x) <= obstacle.x && Math.max(a.x,b.x) >= right(obstacle) &&
        (side === "top" ? a.y <= obstacle.y - clearance : a.y >= bottom(obstacle) + clearance);
    return a.x === b.x && Math.min(a.y,b.y) <= obstacle.y && Math.max(a.y,b.y) >= bottom(obstacle) &&
      (side === "left" ? a.x <= obstacle.x - clearance : a.x >= right(obstacle) + clearance);
  });
}

function crossingCount(points: LayoutPoint[], others: readonly LayoutPoint[][]) {
  let count = 0;
  for (const route of others) {
    for (let i=1; i<points.length; i++) for (let j=1; j<route.length; j++) {
      const a=points[i-1], b=points[i], c=route[j-1], d=route[j];
      if (a.x === b.x && c.y === d.y) {
        if (a.x > Math.min(c.x,d.x) && a.x < Math.max(c.x,d.x) && c.y > Math.min(a.y,b.y) && c.y < Math.max(a.y,b.y)) count++;
      } else if (a.y === b.y && c.x === d.x &&
        c.x > Math.min(a.x,b.x) && c.x < Math.max(a.x,b.x) && a.y > Math.min(c.y,d.y) && a.y < Math.max(c.y,d.y)) count++;
    }
  }
  return count;
}

type EdgeEdit = LayoutDraft["edges"][number];
type Relative = Extract<LayoutOperation, { op: "routeRelative" }>;
const edgeDefault = (edgeKey: string): EdgeEdit => ({ edgeKey, source:"auto", destination:"auto", waypoints:[] });

function blockers(scene: LayoutScene, edge: LayoutEdge) {
  return [
    ...scene.nodes.filter(node => node.key !== edge.from && node.key !== edge.to)
      .map(node => ({ key: node.key, bounds: node.outline, text: node.title })),
    ...scene.obstacles.filter(o => !o.edges?.includes(edge.key) && o.node !== edge.from && o.node !== edge.to),
  ];
}

function route(scene: LayoutScene, edge: LayoutEdge, edit: EdgeEdit, work: Work, relative?: Relative) {
  const from = scene.nodes.find(n => n.key === edge.from)!;
  const to = scene.nodes.find(n => n.key === edge.to)!;
  const protect = blockers(scene, edge);
  const obstacle = relative && protect.find(o => o.key === relative.obstacleKey);
  if (relative && !obstacle)
    throw new LayoutFailure("ambiguousTarget", "Choose an unrelated service or label for this route.", [relative.obstacleKey]);
  const bounds = { x: 1, y: 1, width: scene.width - 2, height: scene.height - 2 };
  const stop = protect.map(o => padded(o.bounds, gap));
  const endpointLabels = scene.obstacles.filter(o=>o.node===edge.from||o.node===edge.to).map(o=>o.bounds);
  const middle = [...stop, ...endpointLabels, padded(from.outline, 1), ...(to === from ? [] : [padded(to.outline, 1)])];
  const planned = (source: LayoutSide, destination: LayoutSide, waypoints: LayoutPoint[]) => {
    const start = { side:source, point:layoutPort(from, source) }, end = { side:destination, point:layoutPort(to, destination) };
    const a = outside(start), b = outside(end);
    if ([...stop,...endpointLabels].some(box => intersectsBox(start.point,a,box) || intersectsBox(b,end.point,box))) return;
    const turns = [a, ...waypoints, b];
    let candidates = [[start.point, a]];
    for (let i=1; i<turns.length; i++) {
      const segments = leg(turns[i-1], turns[i], middle, bounds, work);
      const next = candidates.flatMap(path=>segments.map(segment=>simplify([...path,...segment.slice(1)])));
      candidates=next.filter(path=>!doublesBack(path)).sort((a,b)=>routeScore(a)-routeScore(b)).slice(0,4);
      if(!candidates.length)return;
    }
    const path=candidates.map(points=>simplify([...points,end.point])).find(points=>points.length>=2 &&
      !doublesBack(points)&&(!relative||!obstacle||crossesRelativeSide(points,obstacle.bounds,relative.side,relative.clearance)));
    if (!path || (from === to && source === destination && path.length < 4)) return;
    return { edge: { ...edge, source:start, target:end, path:path.map((end,i):LayoutSegment=>({ type:i ? "L" : "M", end })) }, path, waypoints };
  };
  const candidates = (pin: EdgeEdit["source"], preferred: LayoutSide) =>
    pin === "auto" ? [preferred, ...sideSchema.options.filter(s=>s!==preferred)] : [pin];
  const startSides = candidates(edit.source, edge.source.side), endSides = candidates(edit.destination, edge.target.side);
  if (!relative || !obstacle) {
    for (const source of startSides) for (const destination of endSides) {
      const result = planned(source,destination,edit.waypoints);
      if (result) return result;
    }
  } else {
    const box = obstacle.bounds, horizontal = relative.side === "bottom" || relative.side === "top";
    const increasing = relative.side === "bottom" || relative.side === "right";
    const threshold = horizontal ? (increasing ? bottom(box) : box.y) : increasing ? right(box) : box.x;
    const first = layoutNumber(threshold + (increasing ? 1 : -1) * Math.max(gap, relative.clearance));
    const channels = [...new Set([first, ...stop.flatMap(o=>horizontal ? [o.y, bottom(o)] : [o.x,right(o)])]
      .map(layoutNumber).filter(n=>increasing ? n >= first && n < (horizontal ? scene.height : scene.width) : n <= first && n > 0)
      .sort((a,b)=>Math.abs(a-first)-Math.abs(b-first)))].slice(0,18);
    const routes = [...scene.edges.filter(e=>e.key!==edge.key),...(scene.fixedRoutes??[])].map(e=>pathPoints(e.path,4));
    let winner: ReturnType<typeof planned>;
    let best = Infinity;
    for (const source of startSides) for (const destination of endSides) {
      const start = outside({ side:source, point:layoutPort(from,source) });
      const end = outside({ side:destination, point:layoutPort(to,destination) });
      const startAxis = horizontal ? start.x : start.y, endAxis = horizontal ? end.x : end.y;
      const min = horizontal ? box.x : box.y, max = horizontal ? right(box) : bottom(box);
      const forward = startAxis <= endAxis;
      const left = Math.min(forward ? startAxis : endAxis, min - gap);
      const rightward = Math.max(forward ? endAxis : startAxis, max + gap);
      const pair = forward ? [left,rightward] : [rightward,left];
      for (const lane of channels) {
        if (Math.abs(lane-first) * 2 > best) break;
        const points = pair.map(axis=>layoutPoint(horizontal ? { x:axis,y:lane } : { x:lane,y:axis }));
        // Reserve the across-label leg as one straight segment.
        if (middle.some(o=>intersectsBox(points[0],points[1],o))) continue;
        const result = planned(source,destination,points);
        if (!result) continue;
        const score = crossingCount(result.path,routes)*48 + routeScore(result.path) +
          Number(source!==edge.source.side)*22 + Number(destination!==edge.target.side)*22;
        if (score < best) { best=score; winner=result; }
      }
    }
    if (winner) return winner;
  }
  throw new LayoutFailure("blockedByObstacle", relative ? "There is no clear route on that side of " +
    (obstacle?.text || "the selected obstacle") + " at the requested clearance." :
    "There is no clear route through these points. Move a bend or choose another attachment side.",
  [edge.key, ...(relative ? [relative.obstacleKey] : [])]);
}

function captionPosition(scene: LayoutScene, obstacle: LayoutObstacle, edge: LayoutEdge, protectedBoxes: LayoutBox[]) {
  const points = pathPoints(edge.path);
  const legs = points.slice(1).map((p,i)=>[points[i],p] as const).sort(([a,b],[c,d])=>distance(c,d)-distance(a,b));
  for (const [a,b] of legs) for (const t of [.5,.3,.7,.15,.85]) {
    const x=a.x+(b.x-a.x)*t, y=a.y+(b.y-a.y)*t;
    for (const n of [5,12,22,32]) {
      const { width,height } = obstacle.bounds;
      const options = a.y === b.y
        ? [{ x:x-width/2,y:y-height-n,width,height }, { x:x-width/2,y:y+n,width,height }]
        : [{ x:x+n,y:y-height/2,width,height }, { x:x-width-n,y:y-height/2,width,height }];
      for (const option of options) if (inside({ x:0,y:0,width:scene.width,height:scene.height },option) &&
          !protectedBoxes.some(box=>overlap(option,box)) && !scene.edges.some(e=>through(pathPoints(e.path,5),option)))
        return translate(obstacle.bounds, { x:layoutNumber(option.x-obstacle.bounds.x), y:layoutNumber(option.y-obstacle.bounds.y) });
    }
  }
  throw new LayoutFailure("blockedByObstacle", "The arrow can move there, but its caption has no clear space.", [edge.key,obstacle.key]);
}

function normalize(draft: LayoutDraft): LayoutDraft {
  const compare = (a: string,b: string) => a === b ? 0 : a < b ? -1 : 1;
  return {
    nodes: draft.nodes.map(n=>({ ...n, anchor:layoutPoint(n.anchor) })).sort((a,b)=>compare(a.nodeKey,b.nodeKey)),
    edges: draft.edges.map(e=>({ ...e, waypoints:e.waypoints.map(layoutPoint) })).sort((a,b)=>compare(a.edgeKey,b.edgeKey)),
  };
}

export function composeLayout(base: LayoutScene, input: LayoutDraft, work: Work = {remaining:1_400_000}): LayoutScene {
  const draft = normalize(layoutDraftSchema.parse(input));
  const moves = new Map(draft.nodes.map(n=>[n.nodeKey,n.anchor]));
  const edits = new Map(draft.edges.map(e=>[e.edgeKey,e]));
  const baseByKey = new Map(base.nodes.map(n=>[n.key,n]));
  const baseEdges = new Map(base.edges.map(e=>[e.key,e]));
  if (moves.size !== draft.nodes.length || edits.size !== draft.edges.length)
    throw new LayoutFailure("invalidGeometry","A layout can only have one override per item.");
  for (const key of moves.keys()) {
    const n=baseByKey.get(key);
    if (!n || n.fixed) throw new LayoutFailure("fixedElement","This service is fixed to its displayed location.",[key]);
  }
  for (const key of edits.keys()) {
    const e=baseEdges.get(key);
    if (!e || e.fixed) throw new LayoutFailure("fixedElement","This connection cannot be edited.",[key]);
  }
  if (!moves.size && !edits.size) return base;
  const offsets = new Map<string,LayoutPoint>();
  const nodes = base.nodes.map(n=>{
    const anchor=moves.get(n.key);
    if (!anchor || same(anchor,n.outline)) return n;
    const delta=layoutPoint({x:anchor.x-n.outline.x,y:anchor.y-n.outline.y});
    offsets.set(n.key,delta);
    return { ...n,outline:translate(n.outline,delta),hit:translate(n.hit,delta),
      attachment:n.attachment && Object.fromEntries(Object.entries(n.attachment).map(([side,p])=>[side,add(p,delta)])) };
  });
  const obstacles = base.obstacles.map(o=>{
    const delta=o.node && offsets.get(o.node);
    return delta ? {...o,bounds:translate(o.bounds,delta)} : o;
  });
  const bounds: LayoutBox={x:0,y:0,width:base.width,height:base.height};
  const frames=new Map(base.frames.map(f=>[f.key,f]));
  const ancestors=(parent:string|null)=>{
    const result=new Set<string>();
    for (let id=parent;id && !result.has(id);id=frames.get(id)?.parent??null) result.add(id);
    return result;
  };
  for (const n of nodes.filter(n=>offsets.has(n.key))) {
    const original=baseByKey.get(n.key)!;
    const area=n.parent ? frames.get(n.parent)?.interior : bounds;
    const owned=obstacles.filter(o=>o.node===n.key);
    const footprint=[n.hit,...owned.map(o=>o.bounds)];
    const before=[original.hit,...base.obstacles.filter(o=>o.node===n.key).map(o=>o.bounds)];
    const intersects=(boxes:LayoutBox[],target:LayoutBox)=>boxes.some(b=>overlap(b,target));
    const contains=area && footprint.every(b=>inside(area,b));
    const lineage=ancestors(n.parent);
    const entered=base.frames.some(f=>!lineage.has(f.key) && !intersects(before,f.interior) && intersects(footprint,f.interior));
    if (!contains || entered) throw new LayoutFailure("outsideParent","Keep this service and its label inside the current container.",[n.key]);
    const obstacle=nodes.find(other=>other.key!==n.key && intersects(footprint,other.hit) &&
      !intersects(before,baseByKey.get(other.key)!.hit));
    const ink=obstacles.find(o=>!o.edges && o.node!==n.key && intersects(footprint,o.bounds) &&
      !intersects(before,base.obstacles.find(b=>b.key===o.key)!.bounds));
    if (obstacle || ink) throw new LayoutFailure("blockedByObstacle","The new service position overlaps "+(obstacle?.title||ink?.text||"another diagram item")+".",[n.key, (obstacle||ink)!.key]);
    const fixedRoute=base.fixedRoutes?.find(route=>{
      const path=pathPoints(route.path);
      return footprint.some(box=>through(path,box))&&!before.some(box=>through(path,box));
    });
    if(fixedRoute)throw new LayoutFailure("blockedByObstacle","The move would cover a shared architecture connection.",[n.key,fixedRoute.key]);
  }
  const scene: LayoutScene = { ...base, nodes, obstacles, edges: [...base.edges] };
  const affected = new Set<string>();
  for (const [i,e] of base.edges.entries()) {
    const explicitly = edits.get(e.key);
    const touched = offsets.has(e.from) || offsets.has(e.to);
    const points = pathPoints(e.path);
    const original = new Map(blockers(base,e).map(o=>[o.key,o.bounds]));
    const obstruction = blockers(scene,e).some(o=>o.bounds!==original.get(o.key) && through(points,o.bounds) &&
      (!original.has(o.key) || !through(points,original.get(o.key)!)));
    if (!(explicitly || touched || obstruction)) continue;
    if (e.fixed) throw new LayoutFailure("blockedByObstacle","The move would obstruct a fixed connection.",[e.key]);
    // Captions on edited edges are placed after the connector. Keep captions
    // owned by other connections as protected geometry during routing.
    const result = route(scene,e,explicitly ?? edgeDefault(e.key),work);
    scene.edges[i] = result.edge;
    affected.add(e.key);
  }
  const laidOut: LayoutObstacle[] = [];
  for (const o of scene.obstacles) {
    const changed = o.edges?.filter(key=>affected.has(key)) ?? [];
    const staying = o.edges?.filter(key=>!affected.has(key)) ?? [];
    const crossed = o.movableCaption && o.edges?.some(key=>scene.edges.some(e=>affected.has(e.key) &&
      e.key!==key && through(pathPoints(e.path),o.bounds) && !through(pathPoints(baseEdges.get(e.key)!.path),o.bounds)));
    if (!o.movableCaption || !changed.length && !crossed) { laidOut.push(o); continue; }
    if (staying.length && !crossed) laidOut.push({ ...o, edges:staying });
    for (const [i,key] of [...changed,...(crossed ? staying : [])].entries()) {
      const edge = scene.edges.find(e=>e.key===key)!;
      const others=[...scene.nodes.map(n=>n.outline), ...scene.obstacles.filter(b=>b!==o).map(b=>b.bounds), ...laidOut.map(b=>b.bounds)];
      const box=captionPosition(scene,o,edge,others);
      laidOut.push({ ...o, key:i===0 && (!staying.length || crossed) ? o.key : o.key+":for:"+key, bounds:box, edges:[key] });
    }
  }
  return {...scene,obstacles:laidOut};
}

export function applyLayoutOperations(base: LayoutScene, input: LayoutDraft, operations: readonly LayoutOperation[]) {
  if (operations.length > layoutLimit.operations) throw new LayoutFailure("workLimit","Too many edits in this proposal.");
  const work: Work = { remaining:1_400_000 };
  const starting=normalize(layoutDraftSchema.parse(input));
  const nodes=new Map(starting.nodes.map(n=>[n.nodeKey,n]));
  const edges=new Map(starting.edges.map(e=>[e.edgeKey,e]));
  if(nodes.size!==starting.nodes.length||edges.size!==starting.edges.length)
    throw new LayoutFailure("invalidGeometry","A layout can only have one override per item.");
  const relative=new Map<string,Relative>();
  const draft=()=>normalize({nodes:[...nodes.values()],edges:[...edges.values()]});
  for (const raw of operations) {
    const op=layoutOperationSchema.parse(raw);
    if (op.op==="resetLayout") { nodes.clear(); edges.clear(); relative.clear(); continue; }
    if ("nodeKey" in op) {
      const node=base.nodes.find(n=>n.key===op.nodeKey);
      if (!node || node.fixed) throw new LayoutFailure("fixedElement","Choose a movable service.",[op.nodeKey]);
      if (op.op==="resetNode" || same(layoutPoint(op.anchor),node.outline)) nodes.delete(op.nodeKey);
      else nodes.set(op.nodeKey,{nodeKey:op.nodeKey,anchor:op.anchor});
      continue;
    }
    const edge=base.edges.find(e=>e.key===op.edgeKey);
    if (!edge || edge.fixed) throw new LayoutFailure("fixedElement","Choose an editable connection.",[op.edgeKey]);
    relative.delete(op.edgeKey);
    if (op.op==="resetEdge") { edges.delete(op.edgeKey); continue; }
    const before=edges.get(op.edgeKey)??edgeDefault(op.edgeKey);
    if (op.op==="setPorts") edges.set(op.edgeKey,{...before,source:op.source,destination:op.destination});
    if (op.op==="setWaypoints") edges.set(op.edgeKey,{...before,waypoints:op.waypoints});
    if (op.op==="routeRelative") {
      const scene=composeLayout(base,draft(),work);
      const outcome=route(scene,edge,before,work,op);
      const pin = outcome.edge.source.side===edge.source.side && outcome.edge.target.side===edge.target.side ?
        before : { ...before, source:outcome.edge.source.side,destination:outcome.edge.target.side };
      edges.set(op.edgeKey,{...pin,waypoints:outcome.waypoints});
      relative.set(op.edgeKey,op);
    }
  }
  for (const [key,edge] of edges) if (canonicalLayoutJson(edge)===canonicalLayoutJson(edgeDefault(key))) edges.delete(key);
  const overrides=draft();
  const scene=composeLayout(base,overrides,work);
  for(const [key,operation] of relative) {
    const edge=scene.edges.find(e=>e.key===key)!;
    const item=blockers(scene,edge).find(o=>o.key===operation.obstacleKey);
    if(!item||!crossesRelativeSide(pathPoints(edge.path),item.bounds,operation.side,operation.clearance))
      throw new LayoutFailure("blockedByObstacle","The resulting route cannot keep the requested clearance.",[key,operation.obstacleKey]);
  }
  return { overrides, scene };
}

/** Use a small orthogonal handle path for curved lines, while untouched
 * curves stay intact in the rendered scene. */
export function editableHandles(edge: LayoutEdge): LayoutPoint[] {
  if (edge.path.every(s=>s.type==="M"||s.type==="L")) {
    const points=edge.path.map(s=>s.end);
    if (points.every((p,i)=>i===0||p.x===points[i-1].x||p.y===points[i-1].y)) return points;
  }
  const a=outside(edge.source), b=outside(edge.target);
  return simplify([edge.source.point,a,{x:b.x,y:a.y},b,edge.target.point]);
}

export function dragLayoutSegment(edge: LayoutEdge, index: number, location: LayoutPoint): LayoutOperation {
  const points=editableHandles(edge);
  const a=points[index], b=points[index+1];
  if (!a || !b || (a.x!==b.x && a.y!==b.y)) throw new LayoutFailure("invalidGeometry","Choose a straight segment.");
  const horizontal=a.y===b.y;
  const start=index===0 ? outside(edge.source) : a;
  const end=index===points.length-2 ? outside(edge.target) : b;
  const moved=(p:LayoutPoint)=>layoutPoint(horizontal?{x:p.x,y:location.y}:{x:location.x,y:p.y});
  const waypoints=[...points.slice(1,index),moved(start),moved(end),...points.slice(index+2,-1)];
  if (waypoints.length>layoutLimit.waypoints) throw new LayoutFailure("workLimit","This line has too many bends. Remove a bend first.",[edge.key]);
  return {op:"setWaypoints",edgeKey:edge.key,waypoints};
}

export function resetAllLayout() {
  return emptyLayout();
}

export function layoutCollisions(scene:LayoutScene,edges:readonly LayoutEdge[],limit=30) {
  const findings:LayoutGeometryEvidence["newCollisions"]=[];
  for(const edge of edges){
    const path=pathPoints(edge.path,3);
    const xs=path.map(p=>p.x),ys=path.map(p=>p.y);
    const extent={x:Math.min(...xs)-.01,y:Math.min(...ys)-.01,width:Math.max(...xs)-Math.min(...xs)+.02,height:Math.max(...ys)-Math.min(...ys)+.02};
    for(const item of blockers(scene,edge)){
      if(overlap(extent,item.bounds)&&through(path,item.bounds)){
        findings.push({edgeKey:edge.key,obstacleKey:item.key});
        if(findings.length>=limit)return findings;
      }
    }
  }
  return findings;
}

export function layoutGeometryEvidence(before:LayoutScene,after:LayoutScene,operations:readonly LayoutOperation[]):LayoutGeometryEvidence {
  const changedEdges=after.edges.filter((edge,i)=>edge!==before.edges[i]&&canonicalLayoutJson(edge)!==canonicalLayoutJson(before.edges[i]));
  const changedNodes=after.nodes.filter((node,i)=>node!==before.nodes[i]&&canonicalLayoutJson(node.outline)!==canonicalLayoutJson(before.nodes[i].outline)).map(n=>n.key);
  const keys=new Set(changedEdges.map(e=>e.key));
  const prior=new Set(layoutCollisions(before,before.edges.filter(e=>keys.has(e.key)),500).map(c=>c.edgeKey+"|"+c.obstacleKey));
  const newCollisions=layoutCollisions(after,changedEdges).filter(c=>!prior.has(c.edgeKey+"|"+c.obstacleKey));
  const relativeClearance=operations.flatMap((op,index)=>{
    if(op.op!=="routeRelative"||operations.slice(index+1).some(next=>next.op==="resetLayout"||"edgeKey" in next&&next.edgeKey===op.edgeKey))return [];
    const edge=after.edges.find(e=>e.key===op.edgeKey)!;
    const item=blockers(after,edge).find(item=>item.key===op.obstacleKey);
    return [{edgeKey:op.edgeKey,obstacleKey:op.obstacleKey,side:op.side,minimum:op.clearance,
      satisfied:!!item&&crossesRelativeSide(pathPoints(edge.path),item.bounds,op.side,op.clearance)}];
  });
  return {changedNodes,changedEdges:changedEdges.map(e=>({key:e.key,from:e.from,to:e.to,source:e.source.side,destination:e.target.side})),
    relativeClearance,newCollisions};
}
