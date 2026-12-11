import { deployedPageLimits, type DeployedView } from "./deployed-planner";
import { allowsConfiguredPath, type ArchitectureEvidenceV1 } from "./evidence";

type Resource = ArchitectureEvidenceV1["resources"][number];
type Relationship = ArchitectureEvidenceV1["relationships"][number];

export interface WorkloadSelection {
  id: string;
  label: string;
  resources: Resource[];
  relationships: Relationship[];
  partial: boolean;
}

const maximumWorkloads = 24;
const supportingLinks = new Set([
  "attached-security-group",
  "configured-hostname",
  "execution-role",
  "listener-certificate",
  "resource-group-membership",
]);

export function resourceLabel(resource: Resource) {
  if (resource.nativeId.startsWith("workflow-state-")) {
    return `Workflow ${resource.kind}`;
  }
  if (resource.service === "elbv2") {
    const parts = resource.nativeId.split("/");
    if (resource.kind === "load-balancer" && parts[2]) return parts[2];
    if (resource.kind === "target-group" && parts[1]) return parts[1];
  }
  return resource.nativeId.split(/[:/]/).pop() || resource.kind;
}

function isJourney(edge: Relationship) {
  return (
    edge.kind === "request" ||
    edge.kind === "event" ||
    edge.kind === "failure" ||
    edge.kind === "observed" ||
    edge.qualifier === "workflow-start" ||
    edge.qualifier === "next" ||
    edge.qualifier.startsWith("choice/")
  );
}

function indexEdges(relationships: Relationship[]) {
  const outbound = new Map<string, Relationship[]>();
  const incoming = new Set<string>();
  for (const edge of relationships) {
    if (!isJourney(edge) || !allowsConfiguredPath(edge)) continue;
    incoming.add(edge.target);
    const related = outbound.get(edge.source) ?? [];
    related.push(edge);
    outbound.set(edge.source, related);
  }
  return { outbound, incoming };
}

export function compileSelection(
  snapshot: ArchitectureEvidenceV1,
  ids: readonly string[],
) {
  const unique = new Set(ids);
  if (
    !ids.length ||
    ids.length > deployedPageLimits.resources ||
    unique.size !== ids.length
  ) {
    return null;
  }
  const resources = snapshot.resources.filter((item) => unique.has(item.id));
  if (resources.length !== unique.size) return null;
  const related = snapshot.relationships
    .filter((edge) => unique.has(edge.source) && unique.has(edge.target))
    .sort((left, right) => Number(isJourney(right)) - Number(isJourney(left)));
  return {
    resources,
    relationships: related.slice(0, deployedPageLimits.relationships),
    partial: related.length > deployedPageLimits.relationships,
  };
}

function includeSupportingResources(
  snapshot: ArchitectureEvidenceV1,
  selected: Iterable<string>,
) {
  const ids = new Set(selected);
  const participants = new Set(ids);
  let partial = false;
  for (const edge of snapshot.relationships) {
    const isSupportingConfiguration =
      edge.kind === "configuration" &&
      (supportingLinks.has(edge.qualifier) ||
        edge.qualifier.startsWith("private-link/"));
    const isZeroWeightTarget =
      edge.kind === "request" && edge.settings?.weight === 0;
    if (
      (!isSupportingConfiguration && !isZeroWeightTarget) ||
      !participants.has(edge.source) ||
      ids.has(edge.target)
    )
      continue;
    if (ids.size === deployedPageLimits.resources) {
      partial = true;
      continue;
    }
    ids.add(edge.target);
  }
  const selection = compileSelection(snapshot, Array.from(ids));
  return selection
    ? { ...selection, partial: partial || selection.partial }
    : null;
}

export function suggestScanWorkloads(
  snapshot: ArchitectureEvidenceV1,
): WorkloadSelection[] {
  const { outbound, incoming } = indexEdges(snapshot.relationships);
  const suggested = new Set<string>();
  const results: WorkloadSelection[] = [];
  const memberships = new Map<string, Resource[]>();
  for (const node of snapshot.resources) {
    for (const group of node.workloadGroups ?? []) {
      const members = memberships.get(group) ?? [];
      members.push(node);
      memberships.set(group, members);
    }
  }
  for (const [group, members] of Array.from(memberships).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    if (results.length >= maximumWorkloads || members.length < 2) continue;
    const membersById = members.map((node) => node.id).sort();
    const ids = new Set(membersById.slice(0, deployedPageLimits.resources));
    const neighbours = snapshot.relationships.filter(
      (edge) => isJourney(edge) && allowsConfiguredPath(edge),
    );
    let omitted = membersById.length > ids.size;
    for (const edge of neighbours) {
      const related = membersById.includes(edge.source)
        ? edge.target
        : membersById.includes(edge.target)
          ? edge.source
          : null;
      if (!related || ids.has(related)) continue;
      const node = snapshot.resources.find(
        (resource) => resource.id === related,
      );
      if (node?.workloadGroups?.length) continue;
      if (ids.size === deployedPageLimits.resources) {
        omitted = true;
        continue;
      }
      ids.add(related);
    }
    const selection = includeSupportingResources(snapshot, ids);
    if (!selection) continue;
    membersById.forEach((id) => suggested.add(id));
    const type = group.startsWith("stack-")
      ? "CloudFormation stack"
      : "Tagged application";
    results.push({
      ...selection,
      id: group,
      label: `${resourceLabel(members[0])} · ${type}`,
      partial: omitted || selection.partial,
    });
  }
  const entryPoints = snapshot.resources.filter(
    (node) => outbound.has(node.id) && !incoming.has(node.id),
  );
  const sources = entryPoints.length
    ? entryPoints
    : snapshot.resources.filter((node) => outbound.has(node.id));

  for (const root of sources) {
    if (results.length >= maximumWorkloads) break;
    if (suggested.has(root.id)) continue;
    const collected = new Set([root.id]);
    const queue = [root.id];
    let omitted = false;
    for (let index = 0; index < queue.length; index++) {
      for (const edge of outbound.get(queue[index]) ?? []) {
        if (collected.has(edge.target)) continue;
        if (collected.size === deployedPageLimits.resources) {
          omitted = true;
          break;
        }
        collected.add(edge.target);
        queue.push(edge.target);
      }
    }
    const selection = includeSupportingResources(snapshot, queue);
    if (!selection) continue;
    queue.forEach((id) => suggested.add(id));
    results.push({
      ...selection,
      id: root.id,
      label: resourceLabel(root),
      partial: omitted || selection.partial,
    });
  }
  for (const region of snapshot.source.regions) {
    if (results.length >= maximumWorkloads) break;
    const candidates = snapshot.resources.filter(
      (node) => node.region === region && !suggested.has(node.id),
    );
    for (
      let start = 0;
      start < candidates.length && results.length < maximumWorkloads;
      start += deployedPageLimits.resources
    ) {
      const group = candidates.slice(
        start,
        start + deployedPageLimits.resources,
      );
      const selection = compileSelection(
        snapshot,
        group.map((node) => node.id),
      );
      if (selection) {
        results.push({
          ...selection,
          id: group[0].id,
          label:
            start === 0
              ? `${region} inventory`
              : `${region} inventory ${start / deployedPageLimits.resources + 1}`,
        });
      }
    }
  }
  return results;
}

function relationshipCaption(edge: Relationship) {
  const { qualifier, settings } = edge;
  if (edge.kind === "request") {
    if (qualifier.startsWith("behavior/") && settings?.pattern) {
      return settings.pattern;
    }
    if (
      (qualifier.startsWith("viewer/") || qualifier.startsWith("stage/")) &&
      settings?.path
    ) {
      return settings.method
        ? `${settings.method} ${settings.path}`
        : settings.path;
    }
  }
  if (qualifier.startsWith("gateway-rule/")) return "Forward to backend";
  if (qualifier.startsWith("listener/")) {
    return settings?.weight === 0
      ? "Zero-weight target group"
      : "Forward to target group";
  }
  if (qualifier.startsWith("registration")) return "Registered target";
  return qualifier;
}

export function evidenceView(
  selection: Pick<WorkloadSelection, "label" | "resources" | "relationships">,
): DeployedView {
  return {
    title: selection.label,
    direction: "LR",
    resources: selection.resources,
    relationships: selection.relationships.map((edge) => ({
      evidence: edge,
      caption: relationshipCaption(edge),
      journey: edge.kind,
      primary: isJourney(edge) && allowsConfiguredPath(edge),
    })),
  };
}

export function evidenceSourceLabels(
  snapshot: ArchitectureEvidenceV1,
  view: DeployedView,
) {
  const reads = new Map(snapshot.coverage.map((read) => [read.id, read]));
  const relevant = new Set([
    ...view.resources.flatMap((resource) => resource.evidence),
    ...view.relationships.flatMap(({ evidence }) => evidence.evidence),
  ]);
  return Object.fromEntries(
    snapshot.evidence.flatMap(({ id, readId }) => {
      const read = reads.get(readId);
      return relevant.has(id) && read
        ? [[id, `${read.operation} · ${read.region} · ${read.source}`]]
        : [];
    }),
  );
}
