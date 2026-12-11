import { Graph, layout } from "@dagrejs/dagre";

import icons from "./assets/aws-icons.json";
import type { DeployedView } from "./deployed-planner";
import type { ArchitectureEvidenceV1 } from "./evidence";
import { resourceLabel } from "./workloads";

type Resource = ArchitectureEvidenceV1["resources"][number];
type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };
type Group = { id: string; label: string; layer: number };

const nodeWidth = 182;
const nodeHeight = 62;
const iconByType: Record<string, keyof typeof icons> = {
  "ec2/vpc": "virtual-private-cloud",
  "ec2/subnet": "virtual-private-cloud",
  "ec2/instance": "ec2",
  "lambda/function": "lambda",
  "sqs/queue": "sqs",
  "events/event-bus": "eventbridge",
  "cloudfront/distribution": "cloudfront",
  "apigateway/rest-api": "api-gateway",
  "apigatewayv2/http-api": "api-gateway",
  "stepfunctions/state-machine": "step-functions",
  "stepfunctions/task": "step-functions",
  "stepfunctions/choice": "step-functions",
};

function iconFor({ service, kind }: Resource) {
  const key = iconByType[`${service}/${kind}`];
  if (!key) return undefined;
  const icon = icons[key];
  const markup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${icon.width} ${icon.height}">${icon.body}</svg>`;
  return {
    source: `/architecture/aws/${key}.svg`,
    embedded: `data:image/svg+xml,${encodeURIComponent(markup)}`,
  };
}

function short(text: string, limit: number) {
  return text.length <= limit ? text : text.slice(0, limit - 1) + "…";
}

function position(box: Box) {
  return {
    left: box.x - box.width / 2,
    top: box.y - box.height / 2,
    width: box.width,
    height: box.height,
  };
}

export function buildCanvasLayout(
  view: DeployedView,
  sourceResources: ReadonlyMap<string, Resource>,
) {
  const graph = new Graph({ compound: true, multigraph: true });
  graph.setGraph({
    rankdir: view.direction,
    align: "UL",
    ranksep: 110,
    nodesep: 60,
    edgesep: 26,
    marginx: 28,
    marginy: 38,
  });
  graph.setDefaultEdgeLabel(() => ({}));
  const groups = new Map<string, Group>();

  function addGroup(id: string, label: string, layer: number, parent?: string) {
    if (!groups.has(id)) {
      groups.set(id, { id, label, layer });
      graph.setNode(id, {});
      if (parent) graph.setParent(id, parent);
    }
    return id;
  }

  for (const node of view.resources) {
    let group = addGroup(
      `region/${node.region}`,
      node.region === "global" ? "Global" : node.region,
      0,
    );
    const placement = node.placement;
    const vpc = node.kind === "vpc" ? node.id : placement?.vpc;
    const vpcResource = vpc ? sourceResources.get(vpc) : undefined;
    if (vpcResource) {
      group = addGroup(`vpc/${vpc}`, resourceLabel(vpcResource), 1, group);
    }
    if (placement?.zone) {
      group = addGroup(
        `${group}/zone/${placement.zone}`,
        placement.zone,
        2,
        group,
      );
    }
    const subnet = node.kind === "subnet" ? node.id : placement?.subnet;
    const subnetResource = subnet ? sourceResources.get(subnet) : undefined;
    if (subnetResource) {
      group = addGroup(
        `${group}/subnet/${subnet}`,
        resourceLabel(subnetResource),
        3,
        group,
      );
    }
    graph.setNode(node.id, { width: nodeWidth, height: nodeHeight });
    graph.setParent(node.id, group);
  }

  const routes = view.relationships.map((link) => {
    const { id, source, target, kind } = link.evidence;
    const caption = short(link.caption, 30);
    graph.setEdge(
      source,
      target,
      {
        width: link.primary ? Math.max(60, caption.length * 6.2) : 0,
        height: link.primary ? 18 : 0,
        labelpos: "c",
        weight: kind === "placement" ? 0 : 1,
      },
      id,
    );
    return { link, caption, descriptor: { v: source, w: target, name: id } };
  });

  layout(graph);
  const boundaryFrames = Array.from(groups.values()).map((group) => ({
    ...group,
    ...position(graph.node(group.id)),
  }));
  const resources = view.resources.map((resource) => ({
    resource,
    ...position(graph.node(resource.id)),
    label: short(resourceLabel(resource), 20),
    icon: iconFor(resource),
  }));
  const relationships = routes.map(({ link, caption, descriptor }) => {
    const geometry = graph.edge(descriptor) as Point & { points: Point[] };
    return {
      ...link,
      caption,
      points: geometry.points.map(({ x, y }) => `${x},${y}`).join(" "),
      labelPoint: { x: geometry.x, y: geometry.y },
    };
  });

  return {
    width: Math.ceil(graph.graph().width),
    height: Math.ceil(graph.graph().height) + 36,
    boundaries: boundaryFrames.sort((a, b) => a.layer - b.layer),
    resources,
    relationships,
  };
}
