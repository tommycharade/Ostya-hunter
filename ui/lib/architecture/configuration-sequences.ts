import type { DeployedView } from "./deployed-planner";

type Link = DeployedView["relationships"][number];
export interface ConfigurationSequence {
  id: string;
  title: string;
  branches: { label: string; steps: Link[] }[];
  gap?: string;
}

function enabled(link: Link) {
  return (
    link.evidence.settings?.state !== "disabled" &&
    link.evidence.settings?.state !== "other"
  );
}

function groupOutbound(links: Link[]) {
  const map = new Map<string, Link[]>();
  for (const link of links) {
    const entries = map.get(link.evidence.source) ?? [];
    entries.push(link);
    map.set(link.evidence.source, entries);
  }
  return map;
}

export function buildConfigurationSequences(view: DeployedView) {
  const all = view.relationships.filter(enabled);
  const resources = new Map(view.resources.map((node) => [node.id, node]));
  const outbound = groupOutbound(all);
  const used = new Set<string>();
  const sequences: ConfigurationSequence[] = [];

  for (const viewer of all.filter(({ evidence }) =>
    evidence.qualifier.startsWith("viewer/"),
  )) {
    const route = viewer.evidence.qualifier.split("/").slice(2).join("/");
    const integrations = (outbound.get(viewer.evidence.target) ?? []).filter(
      ({ evidence }) =>
        evidence.qualifier === route ||
        evidence.qualifier.startsWith(route + "/to/"),
    );
    const integration = integrations.length === 1 ? integrations[0] : undefined;
    if (integration) used.add(integration.evidence.id);
    sequences.push({
      id: viewer.evidence.id,
      title: viewer.evidence.settings?.path
        ? `CloudFront ${viewer.evidence.settings.method ?? ""} ${viewer.evidence.settings.path}`
        : "CloudFront request",
      branches: [
        {
          label: "Configured request",
          steps: integration ? [viewer, integration] : [viewer],
        },
      ],
      gap: integration
        ? "Calls made by the application require runtime evidence."
        : "The deployed integration could not be joined to this viewer path.",
    });
  }
  for (const api of all.filter(
    ({ evidence }) =>
      evidence.qualifier.startsWith("stage/") && !used.has(evidence.id),
  )) {
    sequences.push({
      id: api.evidence.id,
      title: api.evidence.settings?.path
        ? `API Gateway ${api.evidence.settings.method ?? ""} ${api.evidence.settings.path}`
        : "API Gateway integration",
      branches: [{ label: "Deployed integration", steps: [api] }],
      gap: "Calls made by the application require runtime evidence.",
    });
  }

  const rules = new Map<string, Link[]>();
  for (const link of all) {
    const parts = link.evidence.qualifier.split("/");
    if (
      parts[0] !== "rule" ||
      link.evidence.kind !== "event" ||
      parts.length < 3
    )
      continue;
    const key = `${link.evidence.source}/${parts[1]}`;
    const targets = rules.get(key) ?? [];
    targets.push(link);
    rules.set(key, targets);
  }
  for (const targets of Array.from(rules.values())) {
    const branches = targets.flatMap((target) => {
      const name = target.evidence.qualifier.split("/")[2];
      const consumers = (outbound.get(target.evidence.target) ?? []).filter(
        ({ evidence }) =>
          evidence.kind === "event" &&
          evidence.qualifier.startsWith("mapping/"),
      );
      consumers.forEach(({ evidence }) => used.add(evidence.id));
      const delivery = consumers.length
        ? consumers.map((consumer) => ({
            label: `Target ${name} · queue delivery`,
            steps: [target, consumer],
          }))
        : [{ label: `Target ${name}`, steps: [target] }];
      const failure = (outbound.get(target.evidence.source) ?? []).find(
        ({ evidence }) =>
          evidence.kind === "failure" &&
          evidence.qualifier.startsWith(
            target.evidence.qualifier.split("/to/")[0] + "/delivery-failure",
          ),
      );
      if (failure)
        delivery.push({
          label: `Target ${name} · delivery failure`,
          steps: [failure],
        });
      return delivery;
    });
    sequences.push({
      id: targets[0].evidence.id,
      title: `EventBridge rule ${targets[0].evidence.qualifier.split("/")[1]}`,
      branches,
      gap: "The rule identifies its targets. Publisher activity requires separate evidence.",
    });
  }
  for (const link of all) {
    const { evidence } = link;
    if (evidence.qualifier.startsWith("mapping/") && !used.has(evidence.id)) {
      sequences.push({
        id: evidence.id,
        title: "Queue delivery",
        branches: [{ label: "Configured event source", steps: [link] }],
        gap: "Publishing and function execution require runtime evidence.",
      });
    } else if (evidence.kind === "failure") {
      const redrive = [
        "sqs-redrive",
        "queue/redrive",
        "queue/dead-letter",
      ].includes(evidence.qualifier);
      const lambda = evidence.qualifier.startsWith("lambda-async-failure/");
      if (redrive || lambda) {
        sequences.push({
          id: evidence.id,
          title: redrive
            ? "Queue dead-letter path"
            : "Lambda asynchronous failure destination",
          branches: [
            { label: "Configured failure destination", steps: [link] },
          ],
        });
      }
    }
  }
  for (const link of all.filter(
    ({ evidence }) => evidence.qualifier === "workflow-start",
  )) {
    const visited = new Set<string>();
    const branches: ConfigurationSequence["branches"] = [];
    let partial = false;
    const walk = (state: string, steps: Link[], label: string) => {
      if (steps.length >= 12 || branches.length >= 8 || visited.has(state)) {
        partial = true;
        return;
      }
      visited.add(state);
      const transitions = outbound.get(state) ?? [];
      const tasks = transitions.filter(({ evidence }) =>
        evidence.qualifier.startsWith("task/"),
      );
      const task = tasks.slice(0, 1);
      if (
        tasks.length > 1 ||
        (!tasks.length && resources.get(state)?.kind === "task")
      )
        partial = true;
      const next = transitions.filter(
        ({ evidence }) =>
          evidence.qualifier === "next" ||
          evidence.qualifier.startsWith("catch/") ||
          evidence.qualifier.startsWith("choice/"),
      );
      if (!next.length) branches.push({ label, steps: [...steps, ...task] });
      for (const item of next) {
        const key = item.evidence.qualifier;
        const name = key.startsWith("catch/")
          ? `Catch ${key.slice(6)}`
          : key.startsWith("choice/")
            ? `Choice ${key.slice(7)}`
            : label;
        walk(item.evidence.target, [...steps, ...task, item], name);
      }
      visited.delete(state);
    };
    walk(link.evidence.target, [link], "Workflow path");
    if (branches.length) {
      sequences.push({
        id: link.evidence.id,
        title: "Step Functions workflow",
        branches,
        gap: partial
          ? "The selected view contains a partial workflow path."
          : undefined,
      });
    }
  }
  return sequences;
}
