export type Point = { x: number; y: number };
export type LabelBounds = Point & { width: number; height: number; edgeId?: string };
export type ConnectionPath = { id: string; points: Point[] };
export type DiagramClarity = {
  labelOverlaps: number;
  linesThroughLabels: number;
  connectionCrossings: number;
  sharedPathLength?: number;
  requiredLabelsInKey?: number;
  prioritizeFlowClarity?: boolean;
  clearances: number[];
};

function pointDistance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function pointToSegment(p: Point, a: Point, b: Point) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

// Endpoint touches and collinear/shared trunks are not ambiguous crossings.
function segmentsCross(a: Point, b: Point, c: Point, d: Point, endpoints = false) {
  const denominator = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x);
  if (Math.abs(denominator) < 1e-8) return false;
  const t = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / denominator;
  const u = ((c.x - a.x) * (b.y - a.y) - (c.y - a.y) * (b.x - a.x)) / denominator;
  const margin = endpoints ? -1e-8 : 1e-8;
  return t > margin && t < 1 - margin && u > margin && u < 1 - margin;
}

function segmentDistance(a: Point, b: Point, c: Point, d: Point) {
  return segmentsCross(a, b, c, d, true) ? 0 : Math.min(
    pointToSegment(a, c, d), pointToSegment(b, c, d),
    pointToSegment(c, a, b), pointToSegment(d, a, b),
  );
}

function boxDistance(a: LabelBounds, b: LabelBounds) {
  return Math.hypot(
    Math.max(0, a.x - b.x - b.width, b.x - a.x - a.width),
    Math.max(0, a.y - b.y - b.height, b.y - a.y - a.height),
  );
}

function pointInside(p: Point, box: LabelBounds) {
  return p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + box.height;
}

function pathToLabel(path: ConnectionPath, box: LabelBounds) {
  const corners = [
    { x: box.x, y: box.y }, { x: box.x + box.width, y: box.y },
    { x: box.x + box.width, y: box.y + box.height }, { x: box.x, y: box.y + box.height },
  ];
  let distance = Infinity;
  for (let i = 1; i < path.points.length; i++) {
    const a = path.points[i - 1], b = path.points[i];
    if (pointInside(a, box) || pointInside(b, box)) return 0;
    for (let j = 0; j < 4; j++) {
      distance = Math.min(distance, segmentDistance(a, b, corners[j], corners[(j + 1) % 4]));
    }
    if (distance === 0) return 0;
  }
  return distance;
}

function pathsCross(a: ConnectionPath, b: ConnectionPath) {
  const endsA = [a.points[0], a.points.at(-1)];
  const endsB = [b.points[0], b.points.at(-1)];
  if (endsA.some(p => p && endsB.some(q => q && pointDistance(p, q) < 2))) return false;
  for (let i = 1; i < a.points.length; i++) {
    const p = a.points[i - 1], q = a.points[i];
    for (let j = 1; j < b.points.length; j++) {
      const r = b.points[j - 1], s = b.points[j];
      if (Math.max(p.x, q.x) < Math.min(r.x, s.x) || Math.max(r.x, s.x) < Math.min(p.x, q.x) || Math.max(p.y, q.y) < Math.min(r.y, s.y) || Math.max(r.y, s.y) < Math.min(p.y, q.y)) continue;
      if (segmentsCross(p, q, r, s, true)) return true;
    }
  }
  return false;
}

export function firstCrossingPair(paths: readonly ConnectionPath[]) {
  for (const [index, path] of Array.from(paths.entries())) {
    const crossing = paths.slice(index + 1).find(peer => pathsCross(path, peer));
    if (crossing) return [path.id, crossing.id];
  }
  return [];
}

function sharedPathLength(a: ConnectionPath, b: ConnectionPath) {
  let length = 0;
  const shared = (p: number, q: number, r: number, s: number) =>
    Math.max(0, Math.min(Math.max(p, q), Math.max(r, s)) - Math.max(Math.min(p, q), Math.min(r, s)));
  for (let i = 1; i < a.points.length; i++) {
    const [p, q] = [a.points[i - 1], a.points[i]];
    for (let j = 1; j < b.points.length; j++) {
      const [r, s] = [b.points[j - 1], b.points[j]];
      if (p.y === q.y && p.y === r.y && p.y === s.y) length += shared(p.x, q.x, r.x, s.x);
      if (p.x === q.x && p.x === r.x && p.x === s.x) length += shared(p.y, q.y, r.y, s.y);
    }
  }
  return length;
}

// Geometry is measured once per SVG. Only screen-space gap scoring repeats on
// resize; these observations never change or validate the canonical graph.
export function measureDiagramClarity(labels: readonly LabelBounds[], paths: readonly ConnectionPath[], measureSharedPaths = false): DiagramClarity {
  const clarity: DiagramClarity = { labelOverlaps: 0, linesThroughLabels: 0, connectionCrossings: 0, clearances: [] };
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i];
    for (const other of labels.slice(i + 1)) {
      if (label.x < other.x + other.width && other.x < label.x + label.width && label.y < other.y + other.height && other.y < label.y + label.height) clarity.labelOverlaps++;
      else clarity.clearances.push(boxDistance(label, other));
    }
    for (const path of paths) {
      // Mermaid deliberately places a connection's own caption on its line.
      if (label.edgeId === path.id) continue;
      const distance = pathToLabel(path, label);
      if (distance < 0.01) clarity.linesThroughLabels++;
      else if (Number.isFinite(distance)) clarity.clearances.push(distance);
    }
  }
  for (let i = 0; i < paths.length; i++) {
    for (const other of paths.slice(i + 1)) {
      if (pathsCross(paths[i], other)) clarity.connectionCrossings++;
      if (measureSharedPaths) {
        clarity.sharedPathLength = (clarity.sharedPathLength ?? 0) + sharedPathLength(paths[i], other);
      }
    }
  }
  return clarity;
}

export function clarityPenalty(clarity: DiagramClarity | undefined, scale: number) {
  if (!clarity) return 1;
  // Six screen pixels is the desired breathing room around labels. Spacious
  // only wins when its clearer routing/gaps outweigh its smaller fitted text.
  const crowding = clarity.clearances.reduce((sum, gap) => sum + Math.max(0, 1 - gap * Math.min(scale, 1.5) / 6), 0);
  const crossingWeight = clarity.prioritizeFlowClarity ? 0.36 : 0.08;
  const keyWeight = clarity.prioritizeFlowClarity ? 0.75 : 0.35;
  return 1 + clarity.labelOverlaps + clarity.linesThroughLabels * 0.5 +
    clarity.connectionCrossings * crossingWeight + (clarity.sharedPathLength ?? 0) / 180 +
    (clarity.requiredLabelsInKey ?? 0) * keyWeight + crowding * 0.2;
}
