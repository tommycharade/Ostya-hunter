import type { AwsBoundary } from "../../shared/aws-topology.ts";
import type { Box } from "./aws-topology-routing.ts";

export type AwsZoneColumn = {
  originalLabelBounds?: Pick<Box, "x" | "width">;
  zonePeers?: Partial<Record<"left" | "right", string>>;
};
type ZoneFrame = Box & AwsZoneColumn & {
  boundary: Pick<AwsBoundary, "id" | "parentId"> & { kind: string };
  subnetSpan?: { subnetIds: readonly string[] };
};

/** Extend each real column and its subnet artwork to the shared AZ divider. */
export function joinAwsZoneColumns<T extends ZoneFrame>(frames: T[]): T[] {
  const joined = frames.map(frame => ({ ...frame }));
  const zoneGroups = new Map<string, T[]>();
  for (const frame of joined) {
    const { kind, parentId } = frame.boundary;
    if (kind !== "az" || !parentId) continue;
    const group = zoneGroups.get(parentId) ?? [];
    group.push(frame);
    zoneGroups.set(parentId, group);
  }
  function extend(zone: T, side: "left" | "right", divider: number) {
    for (const frame of joined) {
      if (frame !== zone && (frame.boundary.kind !== "subnet" || frame.boundary.parentId !== zone.boundary.id)) continue;
      // Caption and heading anchors share the original route geometry.
      frame.originalLabelBounds ??= { x: frame.x, width: frame.width };
      frame.width = side === "right" ? divider - frame.x : frame.x + frame.width - divider;
      if (side === "left") frame.x = divider;
    }
  }
  for (const zones of zoneGroups.values()) {
    zones.sort((a, b) => a.x - b.x);
    for (const [index, right] of zones.slice(1).entries()) {
      const left = zones[index];
      if (left.y !== right.y || left.x + left.width > right.x) continue;
      const divider = (left.x + left.width + right.x) / 2;
      left.zonePeers = { ...left.zonePeers, right: right.boundary.id };
      right.zonePeers = { ...right.zonePeers, left: left.boundary.id };
      extend(left, "right", divider);
      extend(right, "left", divider);
    }
  }
  return joined;
}

export function joinedAwsZoneOutline(frame: ZoneFrame) {
  const { zonePeers, x, y, width, height } = frame;
  if (!zonePeers) return undefined;
  const right = x + width, bottom = y + height;
  if (!zonePeers.left) return `M${right} ${y}H${x}V${bottom}H${right}`;
  if (!zonePeers.right) return `M${x} ${y}H${right}V${bottom}H${x}`;
  return `M${x} ${y}H${right} M${x} ${bottom}H${right}`;
}

/** Keep the divider out of a shared band's artwork and away from text. */
export function awsZoneDividers(frames: readonly ZoneFrame[], captions: readonly Box[]) {
  const subnetParents = new Map(frames.filter(frame => frame.boundary.kind === "subnet")
    .map(frame => [frame.boundary.id, frame.boundary.parentId]));
  return frames.flatMap(frame => {
    const peerId = frame.zonePeers?.left;
    if (!peerId) return [];
    const peer = frames.find(item => item.boundary.id === peerId);
    if (!peer) return [];
    const bands = frames.filter(band => {
      const parents = band.subnetSpan?.subnetIds.map(id => subnetParents.get(id));
      return parents?.includes(frame.boundary.id) && parents.includes(peerId);
    });
    const bottom = Math.min(frame.y + frame.height, peer.y + peer.height);
    const cuts = [...bands, ...captions.filter(box => box.x - 2 <= frame.x && box.x + box.width + 2 >= frame.x)]
      .filter(box => box.y < bottom && box.y + box.height > frame.y).sort((a, b) => a.y - b.y);
    const path: string[] = [];
    let top = frame.y;
    for (const cut of cuts) {
      if (top < cut.y) path.push(`M${frame.x} ${top}V${cut.y}`);
      top = Math.max(top, Math.min(bottom, cut.y + cut.height));
    }
    if (top < bottom) path.push(`M${frame.x} ${top}V${bottom}`);
    return path.length ? [`<path data-aws-zone-divider="true" aria-hidden="true" d="${path.join(" ")}" fill="none" stroke="#2780aa" stroke-dasharray="6 4"/>`] : [];
  }).join("");
}
