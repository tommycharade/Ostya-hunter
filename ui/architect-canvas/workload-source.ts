import { awsIcons } from "./aws-icons";
import { workloadBoundary, type WorkloadCanvasPayload } from "./protocol";
import type {
  AwsBoundary,
  AwsFlow,
  AwsPlacement,
} from "./upstream/shared/aws-topology";

// Use local aliases, never resource names or AWS identifiers, as DOM and ELK IDs.
// Build a read-only topology, including singletons and disconnected resources.
// No service detail records or editable Architect revisions are fabricated.
export function workloadSource(
  payload: WorkloadCanvasPayload,
  vertical: boolean,
  spacious: boolean,
) {
  const boundaries = new Map<string, AwsBoundary>();
  const placements: AwsPlacement[] = [];
  const ids = new Map<string, string>();
  const subjects: Record<
    string,
    { key: string | null; label: string; role: string; actor: boolean }
  > = {};
  function boundary(
    kind: AwsBoundary["kind"],
    label: string,
    parentId: string | null = null,
  ) {
    const key = JSON.stringify([parentId, kind, label]);
    const found = boundaries.get(key);
    if (found) return found.id;
    const id = "b" + boundaries.size;
    boundaries.set(key, {
      id,
      parentId,
      kind,
      label: label.slice(0, 80),
      tier: kind === "subnet" ? "other" : null,
    });
    return id;
  }
  const nodes = payload.nodes.map((node, i) => {
    const id = "n" + i;
    ids.set(node.key, id);
    const { service, kind, network, region } = node;
    const account = boundary(
      "account",
      workloadBoundary(service, node.account),
    );
    let home = !region
      ? account
      : region === "global"
        ? boundary("global", "Global", account)
        : boundary("region", region, account);
    const spans: string[] = [];
    if (network?.vpc && region && region !== "global") {
      home = boundary("vpc", network.vpc, home);
      if (network.zone) home = boundary("az", network.zone, home);
      for (const { name, zone } of network.subnets ?? []) {
        const parent = zone ? boundary("az", zone, home) : home;
        spans.push(boundary("subnet", name, parent));
      }
      if (spans.length === 1) home = spans.pop()!;
    }
    const icon =
      service === "ec2" && ["subnet", "vpc"].includes(kind)
        ? "virtual-private-cloud"
        : service === "logs"
          ? "cloudwatch"
          : Object.hasOwn(awsIcons, service)
            ? awsIcons[service]
            : null;
    const resourceIcon =
      service === "s3" && kind === "bucket"
        ? "s3-bucket"
        : service === "sqs" && kind === "queue"
          ? "sqs-queue"
          : service === "sns" && kind === "topic"
            ? "sns-topic"
            : null;
    placements.push({
      nodeId: id,
      boundaryId: home,
      status: "observed",
      spans,
      resourceIcon,
      notes: [],
    });
    const name = node.name.trim() || service;
    const label = name.length > 38 ? name.slice(0, 37) + "…" : name;
    subjects[id] = { key: icon, label, role: "", actor: false };
    return { id, label, icon, group: null };
  });
  const flows: AwsFlow[] = [];
  const edges = payload.links.map(
    ({ source, target, label, kind }, edgeIndex) => {
      const from = ids.get(source),
        to = ids.get(target);
      if (!from || !to) throw new Error("Missing workload endpoint");
      const role =
        kind === "request" || kind === "event" || kind === "failure"
          ? kind
          : kind === "observed"
            ? "dependency"
            : "configuration";
      flows.push({
        edgeIndex,
        from,
        to,
        role,
        journey: "Workload",
        caption: label.slice(0, 44),
        required: true,
      });
      return { from, to, label: label.slice(0, 100) };
    },
  );
  const direction = vertical ? "TB" : "LR";
  return (
    "aws-topology:" +
    JSON.stringify({
      workload: true,
      direction,
      spacing: spacious ? "spacious" : "compact",
      graph: {
        id: "workload",
        title: payload.title,
        description: "Workload resources and configured connections",
        direction,
        groups: [],
        nodes,
        edges,
      },
      topology: {
        version: 1,
        boundaries: [...boundaries.values()],
        placements,
        supportingEdges: [],
        presentation: { flows, nodes: [], references: [] },
      },
      subjects,
      icons: {},
      references: [],
    })
  );
}
