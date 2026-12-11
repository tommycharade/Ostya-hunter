import type { ELK, ElkNode, ElkPort } from "elkjs/lib/elk-api";
import type { AwsTopology } from "../../shared/aws-topology.ts";
import type { ArchitectureDiagram } from "../../shared/infrastructure/diagrams.ts";
import {
  compound,
  fixPorts,
  layered,
  link,
  locations,
  port,
  portId,
  positionedPort,
  route,
} from "./elk-layered.ts";
import type { Glyph, Side } from "./elk-layered.ts";
import type { Box, Point } from "./aws-topology-routing.ts";

type Crossing = { index: number; inside: string; incoming: boolean; side: Side; reversed: boolean };

/** A worker pool attached to both private subnets is one service, not a copy in each AZ.
 * Arrange the two subnet tiers first and use their real boundary ports in the outer solve. */
export async function pairedSubnetLayout(
  engine: ELK,
  topology: AwsTopology,
  graph: ArchitectureDiagram,
  glyphs: Map<string, Glyph>,
  spacious: boolean,
) {
  const networks = topology.boundaries.filter((b) => b.kind === "vpc");
  if (networks.length !== 1) return;
  const vpc = networks[0];
  const children = (id: string) => topology.boundaries.filter((b) => b.parentId === id);
  const zones = children(vpc.id);
  if (zones.length !== 2 || zones.some((z) => z.kind !== "az" || children(z.id).length !== 2)) return;
  const publicCells = zones.map((z) => children(z.id).find((b) => b.kind === "subnet" && b.tier === "public"));
  const privateCells = zones.map((z) =>
    children(z.id).find((b) => b.kind === "subnet" && b.tier === "private-app"),
  );
  if ([...publicCells, ...privateCells].some((c) => !c || children(c.id).length)) return;
  const placed = (id: string) => topology.placements.filter((p) => p.boundaryId === id);
  if (zones.some((z) => placed(z.id).length)) return;
  const nats = publicCells.map((c) => placed(c!.id));
  if (
    nats.some((p) => p.length !== 1 || p[0].resourceIcon !== "nat-gateway") ||
    privateCells.some((c) => placed(c!.id).length)
  )
    return;
  const inside = placed(vpc.id),
    icons = new Map(graph.nodes.map((n) => [n.id, n.icon]));
  const shared = inside.filter((p) => p.spans.length === 2 && privateCells.every((c) => p.spans.includes(c!.id)));
  const worker = shared.find((p) => icons.get(p.nodeId) === "ec2")?.nodeId;
  const compute = shared.find((p) => icons.get(p.nodeId) === "batch")?.nodeId;
  const gateway = inside.find((p) => p.resourceIcon === "internet-gateway")?.nodeId;
  if (inside.length !== 3 || !worker || !compute || !gateway) return;
  const nat = nats.map((p) => p[0].nodeId),
    members = new Set([compute, worker, gateway, ...nat]);
  if ([...members].some((id) => !glyphs.get(id)?.icon)) return;
  const between = (from: string, to: string) =>
    graph.edges.flatMap((e, i) => (e.from === from && e.to === to ? [i] : []));
  const pairs = [[compute, worker], ...nat.map((n) => [worker, n]), ...nat.map((n) => [n, gateway])];
  const links = pairs.map(([from, to]) => between(from, to));
  if (links.some((l) => l.length !== 1)) return;
  const [run, toA, toB, outA, outB] = links.map((l) => l[0]);
  const internal = new Set([run, toA, toB, outA, outB]);
  const cross: Crossing[] = [];
  const sides = new Map<string, Map<number, Side>>();
  const assign = (id: string, index: number, side: Side) => {
    const ports = sides.get(id) ?? new Map();
    ports.set(index, side);
    sides.set(id, ports);
  };
  const workerPortOrder = new Map<number, number>();
  for (const [index, e] of graph.edges.entries()) {
    const source = members.has(e.from),
      target = members.has(e.to);
    if (source && target && !internal.has(index)) return;
    if (source === target) continue;
    const role = topology.presentation?.flows.find((f) => f.edgeIndex === index)?.role;
    const id = target ? e.to : e.from;
    if ((target && id !== compute) || (source && id !== worker)) return;
    const repository = icons.get(e.to) === "elastic-container-registry";
    const result = icons.get(e.to) === "s3" && /\b(writ\w*|put\w*|store\w*|upload\w*)\b/i.test(e.label);
    assign(id, index, target ? "NORTH" : result ? "SOUTH" : "EAST");
    workerPortOrder.set(index, repository ? 0 : role === "event" ? 1 : 2);
    cross.push({
      index,
      inside: id,
      incoming: target,
      side: target ? "NORTH" : repository ? "EAST" : "SOUTH",
      reversed: repository,
    });
  }
  assign(compute, run, "EAST");
  assign(worker, run, "WEST");
  for (const [i, id] of nat.entries()) {
    const to = [toA, toB][i],
      out = [outA, outB][i];
    assign(worker, to, "NORTH");
    assign(id, to, "SOUTH");
    assign(id, out, "NORTH");
    assign(gateway, out, "SOUTH");
  }
  function leaf(id: string) {
    const glyph = glyphs.get(id)!,
      node: ElkNode = { id, width: glyph.width, height: glyph.height };
    const entries = [...sides.get(id)!].sort(([a], [b]) => a - b);
    const ports = entries.map(([index, side]) => {
      const peers = entries.filter(([, s]) => s === side);
      if (id === worker && side === "EAST")
        peers.sort(([a], [b]) => (workerPortOrder.get(a) ?? 0) - (workerPortOrder.get(b) ?? 0));
      return port(
        glyph,
        index,
        side,
        peers.findIndex(([i]) => i === index),
        peers.length,
      );
    });
    fixPorts(node, ports);
    return node;
  }
  const local = compound(
    "/private-services",
    [leaf(compute), leaf(worker)],
    layered("RIGHT", 20, spacious ? 90 : 70),
    48,
    12,
  );
  local.edges = [link(run, portId(compute, run), portId(worker, run))];
  const privateLayout = await engine.layout(local);
  const privateRow: ElkNode = { id: "/private", width: privateLayout.width, height: privateLayout.height };
  const privatePorts: ElkPort[] = [];
  for (const n of privateLayout.children!)
    for (const p of n.ports!) {
      if (p.id === portId(n.id, run)) continue;
      privatePorts.push(
        positionedPort(p.id, p.layoutOptions!["elk.port.side"] as Side, n.x! + p.x!, n.y! + p.y!, {
          width: privateRow.width!,
          height: privateRow.height!,
        }),
      );
    }
  fixPorts(privateRow, privatePorts);
  privateRow.layoutOptions!["elk.layered.layering.layerConstraint"] = "LAST";
  const publicRow = compound("/public", nat.map(leaf), layered("DOWN", spacious ? 182 : 152, 18), 36, 12, 8);
  publicRow.layoutOptions!["elk.layered.layering.layerConstraint"] = "FIRST";
  const grid = compound("/zones", [publicRow, privateRow], layered("DOWN", 14, spacious ? 42 : 28), 32, 8);
  const network = compound("frame/" + vpc.id, [leaf(gateway), grid], layered("DOWN", 20, 18), 38, 8);
  network.layoutOptions!["elk.portConstraints"] = "FIXED_SIDE";
  network.ports = cross.map((e) => ({
    id: portId(network.id, e.index),
    width: 0,
    height: 0,
    layoutOptions: { "elk.port.side": e.side },
  }));
  const shell = compound("/vpc-solve", [network], layered("DOWN", 20, 18), 5, 5);
  shell.edges = [
    link(toA, portId(nat[0], toA), portId(worker, toA)),
    link(toB, portId(nat[1], toB), portId(worker, toB)),
    link(outA, portId(gateway, outA), portId(nat[0], outA)),
    link(outB, portId(gateway, outB), portId(nat[1], outB)),
  ];
  for (const c of cross) {
    const boundary = portId(network.id, c.index),
      service = portId(c.inside, c.index);
    shell.edges.push(
      c.incoming !== c.reversed ? link(c.index, boundary, service) : link(c.index, service, boundary),
    );
  }
  const solved = await engine.layout(shell),
    pos = locations(solved),
    net = pos.get(network.id)!;
  const relative = (b: Box): Box => ({ x: b.x - net.x, y: b.y - net.y, width: b.width, height: b.height });
  const cards = new Map(nat.concat(gateway).map((id) => [id, relative(pos.get(id)!)]));
  const pub = relative(pos.get(publicRow.id)!),
    priv = relative(pos.get(privateRow.id)!),
    az = relative(pos.get(grid.id)!);
  for (const n of privateLayout.children!)
    cards.set(n.id, { x: priv.x + n.x!, y: priv.y + n.y!, width: n.width!, height: n.height! });
  const left = Math.min(pub.x, priv.x),
    right = Math.max(pub.x + pub.width, priv.x + priv.width),
    half = (right - left) / 2;
  const cut = left + half;
  if (
    cards.get(nat[0])!.x + cards.get(nat[0])!.width > cut ||
    cards.get(nat[1])!.x < cut ||
    pub.y + pub.height > priv.y
  )
    return;
  const frames = new Map<string, Box>();
  zones.forEach((z, i) => {
    const x = left + i * half;
    frames.set(z.id, { x: x - (i === 0 ? 6 : 0), y: az.y, width: half + 6, height: az.height });
    frames.set(publicCells[i]!.id, { x, y: pub.y, width: half, height: pub.height });
    frames.set(privateCells[i]!.id, { x, y: priv.y, width: half, height: priv.height });
  });
  const routes = new Map<number, Point[]>();
  for (const index of internal)
    routes.set(
      index,
      index === run
        ? route(privateLayout, run).map((p) => ({ x: p.x + priv.x, y: p.y + priv.y }))
        : route(solved, index, true).map((p) => ({ x: p.x - net.x, y: p.y - net.y })),
    );
  for (const e of cross)
    routes.set(
      e.index,
      route(solved, e.index, e.reversed).map((p) => ({ x: p.x - net.x, y: p.y - net.y })),
    );
  const proxy: ElkNode = { id: network.id, width: net.width, height: net.height };
  fixPorts(proxy, net.node.ports!);
  return { vpc: vpc.id, proxy, cards, frames, routes, cross, internal };
}
