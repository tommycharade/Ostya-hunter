import { createHash } from "node:crypto";

import type { DesignRevision } from "@/actions/architecture/designs";
import type { CanvasPayload } from "@/architect-canvas/protocol";

import { azureIconByType } from "./resource-icons";
import { evidenceView, resourceLabel } from "./workloads";

type Graph = DesignRevision["payload"]["graph"];
type Resource = Graph["resources"][number]["source"];
type Boundary = {
  id: string;
  kind: "account" | "global" | "region" | "vpc" | "az" | "subnet" | "unplaced";
  label: string;
  parentId: string | null;
  tier: "other" | null;
};

const awsIcons: Record<string, string> = {
  acm: "acm",
  apigateway: "api-gateway",
  apigatewayv2: "api-gateway",
  cloudfront: "cloudfront",
  cloudwatch: "cloudwatch",
  dynamodb: "dynamodb",
  ec2: "ec2",
  ecs: "ecs",
  efs: "efs",
  eks: "elastic-kubernetes-service",
  elbv2: "elb",
  events: "eventbridge",
  iam: "iam",
  kms: "kms",
  lambda: "lambda",
  rds: "rds",
  route53: "route53",
  s3: "s3",
  secretsmanager: "secrets-manager",
  sns: "sns",
  sqs: "sqs",
  stepfunctions: "step-functions",
  vpc: "virtual-private-cloud",
  waf: "waf",
  wafv2: "waf",
};

const idFor = (key: string) =>
  "n_" + createHash("sha256").update(key).digest("hex").slice(0, 24);
const bounded = (value: string, max: number) =>
  value.replace(/\s+/g, " ").trim().slice(0, max).trimEnd();

type PlacementLookup = (
  reference: string,
  owner: Resource,
) => Resource | undefined;

function placementLookup(inventory: readonly Resource[]): PlacementLookup {
  const byId = new Map(inventory.map((resource) => [resource.id, resource]));
  const nameKey = (account: string, region: string, nativeId: string) =>
    JSON.stringify([account, region, nativeId]);
  const byNativeId = new Map(
    inventory.map((resource) => [
      nameKey(resource.accountId, resource.region, resource.nativeId),
      resource,
    ]),
  );

  return (reference, owner) => {
    const candidate = byId.get(reference);
    if (
      candidate?.accountId === owner.accountId &&
      (candidate.region === owner.region || candidate.kind === "resource-group")
    )
      return candidate;

    return byNativeId.get(nameKey(owner.accountId, owner.region, reference));
  };
}

function awsPlacements(graph: Graph, lookup: PlacementLookup) {
  const boundaries = new Map<string, Boundary>();
  function add(
    kind: Boundary["kind"],
    value: string,
    label: string,
    parentId: string | null = null,
  ) {
    const id = idFor(JSON.stringify([kind, parentId, value]));
    boundaries.set(id, {
      id,
      kind,
      label: bounded(label, 80),
      parentId,
      tier: kind === "subnet" ? "other" : null,
    });
    return id;
  }

  const placements = graph.resources.map(({ source, state }) => {
    const { accountId, region, placement } = source;
    const account = accountId
      ? add("account", accountId, `AWS account ${accountId}`)
      : null;
    const regional =
      account && region && region !== "global"
        ? add("region", region, region, account)
        : null;
    let boundaryId =
      regional ||
      (account && region === "global"
        ? add("global", "global", "Global", account)
        : add("unplaced", "unplaced", "Placement unavailable"));

    const spans: string[] = [];
    const notes =
      state === "proposed"
        ? ["Proposed resource"]
        : ["Observed in the saved Prowler scan"];
    if (regional && placement?.vpc) {
      const vpcResource = lookup(placement.vpc, source);
      const vpcKey = vpcResource?.id ?? placement.vpc;
      const vpcLabel =
        vpcResource?.nativeId ?? (vpcKey.startsWith("r-") ? "VPC" : vpcKey);
      boundaryId = add("vpc", vpcKey, vpcLabel, regional);
      const vpc = boundaryId;
      const subnetIds = Array.from(
        new Set([
          ...(placement.subnet ? [placement.subnet] : []),
          ...(placement.subnets ?? []),
        ]),
      );
      for (const subnetId of subnetIds) {
        const subnet = lookup(subnetId, source);
        if (subnet && subnet.kind !== "subnet") continue;
        const subnetVpc = subnet?.placement?.vpc;
        const subnetVpcKey = subnetVpc
          ? (lookup(subnetVpc, source)?.id ?? subnetVpc)
          : undefined;
        if (subnetVpcKey && subnetVpcKey !== vpcKey) continue;
        const zone =
          subnet?.placement?.zone ??
          (placement.subnet === subnetId ? placement.zone : undefined);
        if (!zone) continue;

        const az = add("az", zone, zone, vpc);
        const key = subnet?.id ?? subnetId;
        const label =
          subnet?.nativeId ?? (key.startsWith("r-") ? "Subnet" : key);
        const boundary = add("subnet", key, label, az);
        if (!spans.includes(boundary)) spans.push(boundary);
      }
      if (spans.length > 8 || spans.length < subnetIds.length) {
        notes.push(
          "Some subnet placement is available only in the source evidence.",
        );
      }
      if (spans.length === 1 && subnetIds.length === 1 && placement.subnet) {
        boundaryId = spans.pop()!;
      }
    }

    return {
      nodeId: idFor(source.id),
      boundaryId,
      spans: spans.slice(0, 8),
      resourceIcon:
        source.service === "sqs" && source.kind === "queue"
          ? "sqs-queue"
          : source.service === "s3" && source.kind === "bucket"
            ? "s3-bucket"
            : source.service === "sns" && source.kind === "topic"
              ? "sns-topic"
              : null,
      status: state,
      notes,
    };
  });
  return { boundaries: Array.from(boundaries.values()), placements };
}

export function nativeCanvasPayload(
  projectId: string,
  selected: DesignRevision,
  historical: boolean,
  source: Omit<CanvasPayload["source"], "revisionId" | "revisionDigest">,
  labels: Record<string, string>,
  sourceResources: readonly Resource[] = [],
): CanvasPayload | null {
  const { graph, name, goal } = selected.payload;
  const aws = graph.cloud === "aws";
  const resources = graph.resources.map((item) => item.source);
  const relationships = graph.relationships.map((item) => item.source);
  if (
    resources.length < 2 ||
    resources.length > (aws ? 48 : 20) ||
    relationships.length < 1 ||
    relationships.length > (aws ? 96 : 30)
  )
    return null;

  const { relationships: views } = evidenceView({
    label: name,
    resources,
    relationships,
  });
  const title = bounded(name, 100) || "Architecture";
  const summary = bounded(goal, 1600) || title;
  const regions = Array.from(
    new Set(
      resources
        .map(({ region }) => region)
        .filter((region) => region && region !== "global"),
    ),
  );
  const region =
    regions.length > 1
      ? "Multiple regions"
      : bounded(regions[0] ?? "Global", 80);
  const lookup = placementLookup([...sourceResources, ...resources]);
  const groups = new Map<string, string>();

  const nodes = graph.resources.map(({ source: resource, state }) => {
    const reference = resource.placement?.resourceGroup;
    const group =
      !aws && reference
        ? idFor(JSON.stringify([resource.accountId, reference]))
        : null;
    if (group && reference) {
      const groupResource = lookup(reference, resource);
      const label = groupResource
        ? resourceLabel(groupResource)
        : reference.startsWith("r-")
          ? "Resource group"
          : reference;
      groups.set(group, bounded(label, 100));
    }
    const scope = `${resource.service}/${resource.kind}`;
    const iconKey = aws ? resource.service : scope;
    const icons = aws ? awsIcons : azureIconByType;
    const icon =
      aws && (scope === "ec2/vpc" || scope === "ec2/subnet")
        ? "virtual-private-cloud"
        : Object.hasOwn(icons, iconKey)
          ? icons[iconKey]
          : null;
    return {
      id: idFor(resource.id),
      label:
        state === "proposed"
          ? `${bounded(resourceLabel(resource), 89)} (proposed)`
          : bounded(resourceLabel(resource), 100) || "Resource",
      icon,
      group,
    };
  });
  if (groups.size > 6) return null;

  const edges = views.map(({ caption, evidence }, index) => ({
    from: idFor(evidence.source),
    to: idFor(evidence.target),
    label: bounded(
      `${graph.relationships[index].state === "proposed" ? "Proposed · " : ""}${caption}`,
      100,
    ),
  }));

  const supportingEdges = views.flatMap(({ primary }, index) =>
    primary ? [] : [index],
  );
  const flows = views.flatMap(({ evidence, primary }, edgeIndex) => {
    if (!primary) return [];
    const role =
      evidence.kind === "observed"
        ? "dependency"
        : evidence.kind === "placement"
          ? "configuration"
          : evidence.kind;
    const journey =
      role === "request"
        ? "Request path"
        : role === "event"
          ? "Event flow"
          : role === "failure"
            ? "Failure path"
            : "Dependencies";
    return [
      {
        edgeIndex,
        from: edges[edgeIndex].from,
        to: edges[edgeIndex].to,
        role,
        journey,
        caption: bounded(edges[edgeIndex].label, 44) || journey,
        required: graph.relationships[edgeIndex].state === "observed",
      },
    ];
  });

  const placement = aws ? awsPlacements(graph, lookup) : null;
  if (placement && placement.boundaries.length > 40) return null;
  const awsTopology = placement
    ? {
        version: 1,
        ...placement,
        supportingEdges,
        presentation: { flows, nodes: [], references: [] },
      }
    : undefined;

  const services = graph.resources.map(
    ({ source: resource, state, details }) => {
      const matching = views.filter(
        ({ evidence }) =>
          evidence.source === resource.id || evidence.target === resource.id,
      );
      const reads = Array.from(
        new Set(
          [
            ...resource.evidence,
            ...matching.flatMap(({ evidence }) => evidence.evidence),
          ].flatMap((id) => (labels[id] ? [labels[id]] : [])),
        ),
      );
      const annotations = Object.entries(details).map(
        ([key, detail]) => `Proposed ${key} · ${detail.value}`,
      );
      const placement = resource.placement;
      const location = [
        placement?.vpc,
        placement?.vnet,
        placement?.resourceGroup,
        placement?.zone,
        placement?.subnet,
        ...(placement?.subnets ?? []),
      ].flatMap((reference) => {
        if (!reference) return [];
        const placed = lookup(reference, resource);
        if (placed) return [resourceLabel(placed)];
        return reference.startsWith("r-") ? [] : [reference];
      });
      return {
        nodeId: idFor(resource.id),
        role: bounded(
          `${state === "proposed" ? "Proposed" : "Observed"} ${resource.kind}`,
          100,
        ),
        description: [resource.nativeId, ...annotations, ...location, ...reads]
          .join("\n")
          .trim()
          .slice(0, 4000),
        review:
          state === "proposed"
            ? "This resource is proposed in this revision."
            : "This resource is linked to the saved Prowler evidence.",
      };
    },
  );

  return {
    projectId,
    name: title,
    revisionNumber: selected.number,
    createdAt: new Date(selected.inserted_at).toISOString(),
    provider: aws ? "AWS" : "Azure",
    region,
    historical,
    source: {
      ...source,
      revisionId: selected.id,
      revisionDigest: selected.digest,
    },
    design: {
      graph: {
        id: idFor(projectId),
        title,
        description: bounded(summary, 600),
        direction: "LR",
        groups: Array.from(groups, ([id, label]) => ({ id, label })),
        nodes,
        edges,
      },
      summary,
      assumptions: [],
      services,
      region,
      ...(awsTopology && { awsTopology }),
    },
  };
}

/** Host-only map for preparing a chat request from a canvas service selection. */
export function canvasServiceLabels(graph: Graph) {
  return Object.fromEntries(
    graph.resources.map(({ source }) => [
      idFor(source.id),
      resourceLabel(source),
    ]),
  );
}
