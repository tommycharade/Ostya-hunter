// Only the authenticated design page and its own same-origin frame use this protocol.
export const canvasProtocol = "ostya-hunter:architect-canvas:v1";

export function workloadBoundary(service: string, account: string) {
  if (service === "supabase") return "Supabase · " + account;
  if (service === "vercel") return "Vercel · " + account;
  return "AWS account " + account;
}

export interface CanvasSource {
  scanId: string;
  snapshotId: string;
  sourceDigest: string;
  revisionId: string;
  revisionDigest: string;
}

export interface CanvasPayload {
  projectId: string;
  name: string;
  revisionNumber: number;
  createdAt: string;
  region: string;
  provider: "AWS" | "Azure";
  design: unknown;
  historical: boolean;
  source: CanvasSource;
}

export type CanvasAction =
  | { type: "ready" | "history" | "latest" | "invalid" }
  | { type: "inspect"; key: string | null }
  | { type: "workload-ready" }
  | { type: "discuss"; serviceId: string; intent: "explain" | "change" };

// The frame receives only visible topology and display summaries. Inspecting a
// node is handled by Hunter, where the authorised evidence stays.
export interface WorkloadNetwork {
  vpc?: string;
  zone?: string;
  subnets?: { name: string; zone?: string | null }[];
}
export interface CanvasResource {
  key: string;
  name: string;
  service: string;
  kind: string;
  account: string;
  region: string;
  network?: WorkloadNetwork;
  caption: string;
  suggested: boolean;
  shared: boolean;
  group: boolean;
  badge?: { count: number; severity?: string; incomplete: boolean };
  hasMatches: boolean;
  security: string;
  data: string;
  coverage: string;
}
export interface WorkloadCanvasPayload {
  title: string;
  direction?: "TB" | "LR";
  nodes: CanvasResource[];
  links: { source: string; target: string; label: string; kind: string }[];
  selected: string | null;
  dark: boolean;
}
