import { z } from "zod";

export const layoutLimit = { bytes: 900_000, coordinate: 65_536, operations: 32, waypoints: 16, history: 40 };
const key = z.string().min(1).max(160).regex(/^[a-zA-Z0-9_:.-]+$/);
const uuid = z.string().uuid();
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const coordinate = z.number().min(-layoutLimit.coordinate).max(layoutLimit.coordinate);
const size = z.number().positive().max(layoutLimit.coordinate);
export const pointSchema = z.object({ x: coordinate, y: coordinate }).strict();
export const layoutBoxSchema = pointSchema.extend({ width: size, height: size }).strict();
export const sideSchema = z.enum(["top", "right", "bottom", "left"]);
const portSide = z.enum(["auto", ...sideSchema.options]);
const port = z.object({ side: sideSchema, point: pointSchema }).strict();

const pathSegment = z.discriminatedUnion("type", [
  z.object({ type: z.literal("M"), end: pointSchema }).strict(),
  z.object({ type: z.literal("L"), end: pointSchema }).strict(),
  z.object({ type: z.literal("Q"), control: pointSchema, end: pointSchema }).strict(),
  z.object({ type: z.literal("C"), first: pointSchema, second: pointSchema, end: pointSchema }).strict(),
]);
const sceneNode = z.object({
  key, title: z.string().max(240), parent: key.nullable(), outline: layoutBoxSchema, hit: layoutBoxSchema,
  fixed: z.boolean().optional(),
  // Adapter-defined attachments can differ from the outline midpoint.
  attachment: z.partialRecord(sideSchema, pointSchema).optional(),
}).strict();
const frame = z.object({ key, parent: key.nullable(), interior: layoutBoxSchema }).strict();
const obstacle = z.object({
  key, bounds: layoutBoxSchema, node: key.optional(), edges: z.array(key).max(100).optional(),
  text: z.string().max(240).optional(), movableCaption: z.boolean().optional(),
}).strict();
const sceneEdge = z.object({
  key, from: key, to: key, label: z.string().max(600), occurrence: z.number().int().min(0).max(127),
  source: port, target: port, path: z.array(pathSegment).min(2).max(193), fixed: z.boolean().optional(),
}).strict();

export const layoutVariantSchema = z.object({
  engine: z.literal("elk").optional(),
  rendererId: z.enum(["aws-topology", "mermaid", "sample"]), rendererVersion: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6), z.literal(7), z.literal(8), z.literal(9), z.literal(10)]),
  direction: z.enum(["LR", "TB"]), spacing: z.enum(["compact", "spacious"]),
}).strict().refine(variant => variant.rendererVersion === 1 || variant.rendererId === "aws-topology",
  "Only AWS topology supports later renderer versions.");
export const layoutSceneSchema = z.object({
  schemaVersion: z.literal(1), variant: layoutVariantSchema, width: size, height: size,
  nodes: z.array(sceneNode).max(96), frames: z.array(frame).max(256),
  obstacles: z.array(obstacle).max(1400), edges: z.array(sceneEdge).max(128),
  fixedRoutes:z.array(z.object({key,path:z.array(pathSegment).min(2).max(193)}).strict()).max(128).optional(),
}).strict();

const moveNode = z.object({ op: z.literal("moveNode"), nodeKey: key, anchor: pointSchema }).strict();
const setPorts = z.object({ op: z.literal("setPorts"), edgeKey: key, source: portSide, destination: portSide }).strict();
const setWaypoints = z.object({ op: z.literal("setWaypoints"), edgeKey: key, waypoints: z.array(pointSchema).max(layoutLimit.waypoints) }).strict();
const routeRelative = z.object({
  op: z.literal("routeRelative"), edgeKey: key, obstacleKey: key, side: sideSchema,
  clearance: z.number().min(0).max(128),
}).strict();
export const layoutOperationSchema = z.discriminatedUnion("op", [
  moveNode, setPorts, setWaypoints, routeRelative,
  z.object({ op: z.literal("resetEdge"), edgeKey: key }).strict(),
  z.object({ op: z.literal("resetNode"), nodeKey: key }).strict(),
  z.object({ op: z.literal("resetLayout") }).strict(),
]);
export const layoutDraftSchema = z.object({
  nodes: z.array(moveNode.omit({ op: true })).max(96),
  edges: z.array(setPorts.omit({ op: true }).extend({ waypoints: setWaypoints.shape.waypoints })).max(128),
}).strict();
export const layoutSelectionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("node"), key }).strict(),
  z.object({ type: z.literal("edge"), key }).strict(),
]);
export const layoutBindingSchema = z.object({
  schemaVersion: z.literal(1), projectId: uuid, revisionId: uuid, viewId: z.literal("architecture"),
  designDigest: digest, baseSceneDigest: digest, variant: layoutVariantSchema,
}).strict();
const customState = z.object({
  mode: z.literal("custom"), binding: layoutBindingSchema, baseGeometry: layoutSceneSchema, overrides: layoutDraftSchema,
}).strict();
const autoState = z.object({ mode: z.literal("automatic") }).strict();
export const layoutPresentationSchema = z.discriminatedUnion("mode", [customState, autoState]);
export const saveLayoutSchema = z.object({
  mutationId: uuid, expectedLayoutVersion: z.number().int().nonnegative(),
  change: z.discriminatedUnion("action", [
    z.object({ action: z.literal("save"), presentation: layoutPresentationSchema, draftDigest: digest, proposalRunId: uuid.optional() }).strict(),
    z.object({ action: z.literal("restore"), version: z.number().int().positive() }).strict(),
  ]),
}).strict();
export const layoutVersionSchema = z.object({
  schemaVersion: z.literal(1), projectId: uuid, revisionId: uuid, viewId: z.literal("architecture"),
  layoutVersion: z.number().int().positive(), parentVersion: z.number().int().nonnegative(),
  mutationId: uuid, savedAt: z.iso.datetime(), presentation: layoutPresentationSchema, draftDigest: digest,
  proposalRunId: uuid.optional(),
}).strict();

export const layoutPlanSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("proposal"), message: z.string().min(1).max(900),
    operations: z.array(layoutOperationSchema).min(1).max(layoutLimit.operations) }).strict(),
  z.object({ outcome: z.literal("clarify"), message: z.string().min(1).max(900) }).strict(),
  z.object({ outcome: z.literal("architectureChange"), message: z.string().min(1).max(900),
    request: z.string().min(1).max(2200) }).strict(),
]);
export const layoutProposalInputSchema = z.object({
  requestId: uuid, text: z.string().trim().min(1).max(4000), selection: layoutSelectionSchema.nullable(),
  layoutVersion: z.number().int().nonnegative(), draftMode:z.enum(["automatic","custom"]), presentation: customState, draftDigest: digest,
}).strict();

export type LayoutPoint = z.infer<typeof pointSchema>;
export type LayoutBox = z.infer<typeof layoutBoxSchema>;
export type LayoutSide = z.infer<typeof sideSchema>;
export type LayoutSegment = z.infer<typeof pathSegment>;
export type LayoutNode = z.infer<typeof sceneNode>;
export type LayoutObstacle = z.infer<typeof obstacle>;
export type LayoutEdge = z.infer<typeof sceneEdge>;
export type LayoutScene = z.infer<typeof layoutSceneSchema>;
export type LayoutVariant = z.infer<typeof layoutVariantSchema>;
export type LayoutOperation = z.infer<typeof layoutOperationSchema>;
export type LayoutDraft = z.infer<typeof layoutDraftSchema>;
export type LayoutBinding = z.infer<typeof layoutBindingSchema>;
export type LayoutPresentation = z.infer<typeof layoutPresentationSchema>;
export type CustomLayout = z.infer<typeof customState>;
export type LayoutVersion = z.infer<typeof layoutVersionSchema>;
export type LayoutSave = z.infer<typeof saveLayoutSchema>;
export type LayoutSelection = z.infer<typeof layoutSelectionSchema>;
export type LayoutPlan = z.infer<typeof layoutPlanSchema>;
export type LayoutProposalInput = z.infer<typeof layoutProposalInputSchema>;

export type LayoutFailureCode = "blockedByObstacle" | "outsideParent" | "ambiguousTarget" | "staleBasis" | "invalidGeometry" | "workLimit" | "fixedElement";
export class LayoutFailure extends Error {
  readonly code: LayoutFailureCode;
  readonly targets: string[];
  constructor(code: LayoutFailureCode, message: string, targets: string[] = []) {
    super(message);
    this.code=code;
    this.targets=targets;
    this.name = "LayoutFailure";
  }
}

export const emptyLayout = (): LayoutDraft => ({ nodes: [], edges: [] });
export const layoutNumber = (n: number) => Math.round(n * 100) / 100 || 0;
export const layoutPoint = (p: LayoutPoint): LayoutPoint => ({ x: layoutNumber(p.x), y: layoutNumber(p.y) });
export const layoutBox = (b: LayoutBox): LayoutBox => ({ ...layoutPoint(b), width: layoutNumber(b.width), height: layoutNumber(b.height) });
export const edgeKey = (index: number) => "e" + index;

// Diagram numbers use hundredths of a diagram unit. JSON objects use sorted
// UTF-16 keys, arrays keep their declared order, and omitted properties stay
// omitted. SHA-256 hashes the UTF-8 bytes of this serialization in both runtimes.
export function canonicalLayoutJson(value: unknown): string {
  return JSON.stringify(value, (_key, child: unknown) => {
    if (!child || typeof child !== "object" || Array.isArray(child)) return child;
    const record = child as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map(name => [name, record[name]]));
  });
}

export async function layoutDigest(value: unknown) {
  const bytes = new TextEncoder().encode(canonicalLayoutJson(value));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
}

export function checkLayoutBytes(value: unknown) {
  if (new TextEncoder().encode(JSON.stringify(value)).length > layoutLimit.bytes)
    throw new LayoutFailure("workLimit", "This layout exceeds the supported size.");
}

export function checkScene(scene: LayoutScene) {
  const unique = (elements: { key: string }[]) => new Set(elements.map(item => item.key)).size === elements.length;
  const nodes = new Set(scene.nodes.map(item => item.key));
  const frames = new Map(scene.frames.map(item => [item.key, item]));
  const edges = new Set(scene.edges.map(item => item.key));
  const bounded = (p: LayoutPoint) => p.x >= -32 && p.y >= -32 && p.x <= scene.width + 32 && p.y <= scene.height + 32;
  const box = (b: LayoutBox) => bounded(b) && bounded({ x: b.x + b.width, y: b.y + b.height });
  const validPath=(path:LayoutScene["edges"][number]["path"])=>path[0].type==="M" &&
    path.every((segment,i)=>(i===0||segment.type!=="M")&&bounded(segment.end)&&
      (segment.type!=="Q"||bounded(segment.control))&&(segment.type!=="C"||bounded(segment.first)&&bounded(segment.second)));
  if (!unique([...scene.nodes, ...scene.frames, ...scene.edges, ...scene.obstacles, ...(scene.fixedRoutes??[])]) ||
      scene.fixedRoutes?.some(route=>!validPath(route.path)) ||
      scene.nodes.some(n => (n.parent && !frames.has(n.parent)) || !box(n.outline) || !box(n.hit) ||
        Object.values(n.attachment || {}).some(p => !bounded(p))) ||
      scene.frames.some(f => !box(f.interior) || (f.parent && !frames.has(f.parent))) ||
      scene.obstacles.some(o => !box(o.bounds) || (o.node && !nodes.has(o.node)) || o.edges?.some(e => !edges.has(e))) ||
      scene.edges.some(e => !nodes.has(e.from) || !nodes.has(e.to) || !validPath(e.path) ||
        !bounded(e.source.point) || !bounded(e.target.point))) {
    throw new LayoutFailure("invalidGeometry", "The diagram geometry is incomplete or exceeds its bounds.");
  }
  for (const frame of scene.frames) {
    const seen = new Set([frame.key]);
    for (let parent = frame.parent; parent; parent = frames.get(parent)?.parent ?? null) {
      if (seen.has(parent)) throw new LayoutFailure("invalidGeometry", "Diagram containers have a cyclic hierarchy.");
      seen.add(parent);
    }
  }
}

export type LayoutGeometryEvidence = {
  changedNodes:string[];
  changedEdges:{key:string;from:string;to:string;source:LayoutSide;destination:LayoutSide}[];
  relativeClearance:{edgeKey:string;obstacleKey:string;side:LayoutSide;minimum:number;satisfied:boolean}[];
  newCollisions:{edgeKey:string;obstacleKey:string}[];
};

export type LayoutProposalRun = {
  id:string;
  projectId:string;
  revisionId:string;
  state:"queued"|"running"|"completed"|"failed"|"cancelled";
  stage:string;
  text?:string;
  error?:string;
  input?:LayoutProposalInput;
  plan?:LayoutPlan;
  geometryEvidence?:LayoutGeometryEvidence;
  obstruction?:{code:LayoutFailureCode;message:string;targets:string[]};
};
