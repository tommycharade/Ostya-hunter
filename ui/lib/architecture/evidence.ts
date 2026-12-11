import { Ajv2020 } from "ajv/dist/2020";

import schema from "./evidence-v1.schema.json";

export interface ArchitectureEvidenceV1 {
  schemaVersion: 1;
  source: {
    scanId: string;
    connectionId: string;
    cloud: "aws" | "azure";
    accountId: string;
    mode: "full" | "scoped";
    regions: string[];
    services: string[];
    checks: string[];
  };
  window: { startedAt: string; endedAt: string };
  coverage: Array<{
    id: string;
    region: string;
    service: string;
    source: "provider" | "cartography" | "runtime";
    operation: string;
    status:
      | "collected"
      | "empty"
      | "unsupported"
      | "denied"
      | "failed"
      | "skipped";
    count?: number;
  }>;
  evidence: Array<{ id: string; readId: string; digest: string }>;
  resources: Array<{
    id: string;
    accountId: string;
    region: string;
    service: string;
    kind: string;
    nativeId: string;
    evidence: string[];
    placement?: {
      vpc?: string;
      subnet?: string;
      subnets?: string[];
      zone?: string;
    };
  }>;
  relationships: Array<{
    id: string;
    source: string;
    target: string;
    kind:
      | "request"
      | "event"
      | "failure"
      | "placement"
      | "configuration"
      | "observed";
    qualifier: string;
    settings?: {
      state?: "enabled" | "disabled" | "other";
      maxReceiveCount?: number;
      maxAttempts?: number;
      sourceQualifier?: string;
      targetQualifier?: string;
      stage?: string;
      method?:
        | "ANY"
        | "DELETE"
        | "GET"
        | "HEAD"
        | "OPTIONS"
        | "PATCH"
        | "POST"
        | "PUT";
      path?: string;
      priority?: number;
      origin?: string;
      originPath?: string;
      pattern?: string;
      protocol?:
        | "HTTP"
        | "HTTPS"
        | "TCP"
        | "TLS"
        | "UDP"
        | "TCP_UDP"
        | "GENEVE"
        | "QUIC"
        | "TCP_QUIC";
      port?: number;
      weight?: number;
    };
    evidence: string[];
  }>;
  gaps: Array<{
    readId: string;
    reason:
      | "unresolved-target"
      | "conflicting-evidence"
      | "unsupported-configuration"
      | "dynamic-target"
      | "coverage-limit"
      | "upstream-unverified";
    source?: string;
    target?: string;
  }>;
}

// Run validation at the Next.js server boundary. UI components receive the
// validated type, so schema compilation never runs under the browser's CSP.
const checkShape = new Ajv2020().compile<ArchitectureEvidenceV1>(schema);

function index<T extends { id: string }>(items: T[]) {
  const byId = new Map(items.map((item) => [item.id, item]));
  if (byId.size !== items.length) {
    throw new Error("Duplicate architecture evidence identity");
  }
  return byId;
}

function utcKey(timestamp: string) {
  const utc = new Date(timestamp);
  if (
    timestamp.startsWith("0000") ||
    !Number.isFinite(utc.getTime()) ||
    utc.toISOString().slice(0, 19) !== timestamp.slice(0, 19)
  ) {
    throw new Error("Invalid evidence collection timestamp");
  }
  return timestamp.slice(0, 19) + timestamp.slice(20, -1).padEnd(6, "0");
}

function nativeScopeMatches(
  source: ArchitectureEvidenceV1["source"],
  resource: ArchitectureEvidenceV1["resources"][number],
) {
  const { accountId, cloud } = source;
  if (cloud === "aws" && resource.nativeId.startsWith("arn:")) {
    const parts = resource.nativeId.split(":");
    const [, , , region, owner] = parts;
    return (
      parts.length >= 6 &&
      (!/^\d+$/.test(owner) || owner === accountId) &&
      (!region || region === resource.region)
    );
  }
  if (cloud === "azure") {
    const [, scope, subscription] = resource.nativeId.toLowerCase().split("/");
    return scope !== "subscriptions" || subscription === accountId;
  }
  return true;
}

export function parseArchitectureEvidence(
  input: unknown,
): ArchitectureEvidenceV1 {
  if (!checkShape(input)) {
    throw new Error("Invalid architecture evidence schema");
  }
  if (utcKey(input.window.endedAt) < utcKey(input.window.startedAt)) {
    throw new Error("Collection ended before it started");
  }
  const source = input.source;
  if ((source.cloud === "aws") !== /^\d{12}$/.test(source.accountId)) {
    throw new Error("Account identifier does not match cloud");
  }

  const regions = new Set(source.regions);
  const services = new Set(source.services);
  const reads = index(input.coverage);
  const facts = index(input.evidence);
  const resources = index(input.resources);
  index(input.relationships);
  for (const item of [...input.coverage, ...input.resources]) {
    if (!regions.has(item.region) || !services.has(item.service)) {
      throw new Error("Evidence is outside the scan scope");
    }
  }
  for (const fact of input.evidence) {
    if (reads.get(fact.readId)?.status !== "collected") {
      throw new Error("Evidence requires a successful nonempty read");
    }
  }
  for (const item of [...input.resources, ...input.relationships]) {
    if (item.evidence.some((reference) => !facts.has(reference))) {
      throw new Error("Missing evidence reference");
    }
  }
  for (const resource of input.resources) {
    if (
      resource.accountId !== source.accountId ||
      !nativeScopeMatches(source, resource)
    ) {
      throw new Error("Resource is outside the account scope");
    }
    for (const kind of ["vpc", "subnet"] as const) {
      const id = resource.placement?.[kind];
      const parent = id && resources.get(id);
      if (
        id &&
        (!parent || parent.kind !== kind || parent.region !== resource.region)
      ) {
        throw new Error("Unresolved resource placement");
      }
    }
    for (const id of resource.placement?.subnets ?? []) {
      const subnet = resources.get(id);
      if (
        !subnet ||
        subnet.kind !== "subnet" ||
        subnet.region !== resource.region
      ) {
        throw new Error("Unresolved resource subnet attachment");
      }
    }
  }
  for (const edge of input.relationships) {
    if (!resources.has(edge.source) || !resources.has(edge.target)) {
      throw new Error("Unresolved relationship endpoint");
    }
    if (edge.kind === "placement" && edge.source === edge.target) {
      throw new Error("A placement relation cannot contain itself");
    }
  }
  for (const gap of input.gaps) {
    if (!reads.has(gap.readId) || (gap.source && !resources.has(gap.source))) {
      throw new Error("Unresolved evidence gap");
    }
  }
  return input;
}
