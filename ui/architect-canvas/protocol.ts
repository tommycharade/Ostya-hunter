// Only the authenticated design page and its own same-origin frame use this protocol.
export const canvasProtocol = "ostya-hunter:architect-canvas:v1";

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
  | { type: "discuss"; serviceId: string; intent: "explain" | "change" };
