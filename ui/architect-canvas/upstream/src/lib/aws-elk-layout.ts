import type { ELK, ElkNode } from "elkjs/lib/elk-api";
import type { ArchitectureDiagram } from "../../shared/infrastructure/diagrams.ts";
import type { AwsTopology } from "../../shared/aws-topology.ts";
import {
  compound,
  layered,
  layoutIconPorts,
  link,
  locations,
  orthogonalPoints,
  portId,
  route,
} from "./elk-layered.ts";
import type { Glyph, Positions } from "./elk-layered.ts";
import { pairedSubnetLayout } from "./elk-paired-subnets.ts";
import type { Box, Point } from "./aws-topology-routing.ts";

export type ElkFrame = { id: string; kind: string; label: string; parent?: string; notes: number; span?: string[] };

function joinSections(a: Point[], b: Point[]) {
  const p = a.at(-1)!,
    q = b[0];
  // ELK rounds the coordinate of a compound port when importing it as a fixed port.
  if (Math.hypot(p.x - q.x, p.y - q.y) > 1.01) throw new Error("The two ELK route sections do not meet.");
  for (const axis of ["x", "y"] as const) {
    const old = p[axis];
    for (let i = a.length - 1; i >= 0 && Math.abs(a[i][axis] - old) < 1e-8; i--) a[i][axis] = q[axis];
  }
  return [...a, ...b.slice(1)];
}

export async function awsElkLayout(
  engine: ELK,
  graph: ArchitectureDiagram,
  topology: AwsTopology,
  cards: Glyph[],
  frames: ElkFrame[],
  direction: "LR" | "TB",
  spacing: "compact" | "spacious",
): Promise<Positions> {
  const spacious = spacing === "spacious",
    glyphs = new Map(cards.map((c) => [c.id, c]));
  const options = layered(
    direction === "LR" ? "RIGHT" : "DOWN",
    spacious ? 66 : 44,
    spacious ? 54 : 30,
    spacious ? 10 : 6,
  );
  const byFrame = new Map(frames.map((frame) => [frame.id, frame]));
  const subnetLayout =
    direction === "TB" && frames.some((frame) => frame.kind === "vpc")
      ? await pairedSubnetLayout(engine, topology, graph, glyphs, spacious)
      : undefined;
  // The artwork may contain extra presentation groups or enterprise references
  // within a VPC. Let the general compound solve place those with their parents.
  const inSubnetLayout = (frame: ElkFrame) =>
    subnetLayout?.frames.has(frame.id) ||
    (!!frame.span?.length && frame.span.every((id) => subnetLayout?.cards.has(id)));
  const paired =
    subnetLayout &&
    byFrame.has(subnetLayout.vpc) &&
    [...subnetLayout.frames.keys()].every((id) => byFrame.has(id)) &&
    frames.every(
      (f) => (f.parent !== subnetLayout.vpc && !subnetLayout.frames.has(f.parent ?? "")) || inSubnetLayout(f),
    ) &&
    cards.every(
      (c) =>
        (c.parent !== subnetLayout.vpc && !subnetLayout.frames.has(c.parent ?? "")) || subnetLayout.cards.has(c.id),
    )
      ? subnetLayout
      : undefined;
  const cross = new Map(paired?.cross.map((e) => [e.index, e]));
  const root = compound("/drawing", [], options, 12, 12);
  const groups = new Map<string, ElkNode>();
  for (const f of frames) {
    if (paired?.vpc === f.id) {
      groups.set(f.id, paired.proxy);
      continue;
    }
    if (paired?.frames.has(f.id) || (paired && f.span?.every((id) => paired.cards.has(id)))) continue;
    const left = f.kind === "external" ? 132 : 8,
      bottom = (f.kind === "actors" ? 34 : f.kind === "external" ? 12 : 8) + f.notes * 16;
    const top = f.kind === "actors" ? 27 : f.kind === "external" ? 41 : f.kind === "region" ? 37 : 38;
    const n = compound("frame/" + f.id, [], options, top, left, bottom);
    if (f.kind === "external")
      n.layoutOptions!["elk.padding"] = `[top=${top},bottom=${bottom},left=${left},right=12]`;
    groups.set(f.id, n);
  }
  const add = (n: ElkNode, parent?: string) => {
    const container = (parent && groups.get(parent)) || root;
    if (!container.children) throw new Error("Unexpected element inside the paired subnet layout.");
    container.children.push(n);
  };
  for (const [id, n] of groups) add(n, byFrame.get(id)?.parent);
  for (const c of cards) {
    if (paired?.cards.has(c.id)) continue;
    add({ id: c.id, width: c.width, height: c.height }, c.parent);
  }
  // Give empty/reserved subnets a visible interior. Nonempty compounds size to their contents.
  for (const [id, g] of groups)
    if (g.children?.length === 0) {
      delete g.children;
      const f = byFrame.get(id)!;
      g.width = Math.max(104, Math.min(360, f.label.length * 8 + 48));
      g.height = 44 + f.notes * 16;
    }
  for (const [id, g] of groups)
    if (byFrame.get(id)?.kind === "region")
      g.children?.sort((a, b) => b.id.replace(/^frame\//, "").localeCompare(a.id.replace(/^frame\//, "")));
  const rootRank = (n: ElkNode) => {
    const k = byFrame.get(n.id.slice(6))?.kind;
    return k === "actors" ? 0 : k === "account" || k === "cloud" ? 1 : 2;
  };
  root.children!.sort((a, b) => rootRank(a) - rootRank(b));
  const reversed = new Set<number>(),
    roles = new Map(topology.presentation?.flows.map((f) => [f.edgeIndex, f.role]));
  const icon = new Map(graph.nodes.map((n) => [n.id, n.icon]));
  root.edges = [];
  graph.edges.forEach((e, i) => {
    if (paired?.internal.has(i)) return;
    const c = cross.get(i);
    const from = c && !c.incoming ? portId(paired!.proxy.id, i) : e.from;
    const to = c?.incoming ? portId(paired!.proxy.id, i) : e.to;
    if (!glyphs.has(e.from) || !glyphs.has(e.to)) throw new Error("Missing service artwork for an ELK connection.");
    // Layer a paired return alongside its request. Restore the canonical arrow direction below.
    if (
      (roles.get(i) === "response" && graph.edges.some((p) => p.from === e.to && p.to === e.from)) ||
      (paired &&
        ((roles.get(i) === "configuration" && icon.get(e.from) === "elastic-container-registry") || c?.reversed))
    )
      reversed.add(i);
    root.edges!.push(reversed.has(i) ? link(i, to, from) : link(i, from, to));
  });
  const result = await layoutIconPorts(engine, root, glyphs),
    positions = locations(result);
  const out: Positions = {
    width: result.width!,
    height: result.height!,
    cards: new Map(),
    frames: new Map(),
    routes: new Map(),
  };
  const box = (n: string): Box => {
    const { x, y, width, height } = positions.get(n)!;
    return { x, y, width, height };
  };
  for (const [id, g] of groups) out.frames.set(id, box(g.id));
  for (const c of cards) if (!paired?.cards.has(c.id)) out.cards.set(c.id, box(c.id));
  const origin = paired ? out.frames.get(paired.vpc)! : { x: 0, y: 0 };
  const shift = <T extends Point>(p: T): T => ({ ...p, x: p.x + origin.x, y: p.y + origin.y });
  if (paired) {
    for (const [id, b] of paired.cards) out.cards.set(id, shift(b));
    for (const [id, b] of paired.frames) out.frames.set(id, shift(b));
    for (const span of frames.filter((f) => f.span?.length && f.span.every((id) => paired.cards.has(id)))) {
      const members = span.span!.map((id) => out.cards.get(id)!);
      const x = Math.min(...members.map((b) => b.x)) - 7,
        y = Math.min(...members.map((b) => b.y)) - 7;
      out.frames.set(span.id, {
        x,
        y,
        width: Math.max(...members.map((b) => b.x + b.width)) + 7 - x,
        height: Math.max(...members.map((b) => b.y + b.height)) + 7 - y,
      });
    }
  }
  graph.edges.forEach((_, i) => {
    const inner = paired?.routes.get(i)?.map(shift);
    const outer = paired?.internal.has(i) ? undefined : route(result, i, reversed.has(i));
    const points =
      inner && outer
        ? cross.get(i)!.incoming
          ? joinSections(outer, inner)
          : joinSections(inner, outer)
        : (inner ?? outer!);
    out.routes.set(i, orthogonalPoints(points));
  });
  return out;
}
