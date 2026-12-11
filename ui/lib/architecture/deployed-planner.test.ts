import { describe, expect, it } from "vitest";

import { buildDeployedPresentation } from "./deployed-planner";
import { parseArchitectureEvidence } from "./evidence";
import sample from "./sample-v1.json";
import { evidenceView, resourceLabel, suggestScanWorkloads } from "./workloads";

function reference() {
  const snapshot = parseArchitectureEvidence(structuredClone(sample));
  const { resources, relationships } = snapshot;
  const participants = Array.from(
    new Set(relationships.flatMap((edge) => [edge.source, edge.target])),
  );
  const selection = buildDeployedPresentation(
    snapshot,
    participants,
    relationships.map((edge) => edge.id),
  );
  const result = {
    title: "Reference workload",
    direction: "LR",
    nodes: selection.modelInput.resources.map((node) => node.id),
    connections: selection.modelInput.connections.map((edge) => ({
      id: edge.id,
      caption: "Forward request",
      journey: "Request routing",
    })),
    primary: selection.modelInput.eligiblePrimary,
  };
  return { snapshot, resources, relationships, selection, result };
}

describe("deployed-evidence Architect planner", () => {
  it("keeps the exact graph behind redacted model aliases", () => {
    const { resources, relationships, selection, result, snapshot } =
      reference();
    const modelInput = JSON.stringify(selection.modelInput);
    expect(modelInput).not.toContain(snapshot.source.accountId);
    expect(modelInput).not.toContain(snapshot.source.scanId);
    for (const node of resources)
      expect(modelInput).not.toContain(node.nativeId);
    for (const edge of relationships)
      expect(modelInput).not.toContain(edge.qualifier);

    const view = selection.apply(result);
    expect(view.relationships.map((link) => link.evidence)).toEqual(
      relationships,
    );
    expect(view.resources.every((node) => resources.includes(node))).toBe(true);
  });

  it("keeps a zero-weight destination visible outside the primary path", () => {
    const { snapshot, relationships } = reference();
    const edge = relationships[0];
    edge.kind = "request";
    edge.qualifier = "listener/example/rule/default/forward/1";
    edge.settings = { weight: 0 };
    const ids = [edge.source, edge.target];
    const resources = snapshot.resources.filter((node) =>
      ids.includes(node.id),
    );
    const presentation = buildDeployedPresentation(snapshot, ids, [edge.id]);
    const plan = {
      title: "Weighted forwarding",
      direction: "LR",
      nodes: presentation.modelInput.resources.map(({ id }) => id),
      connections: [
        { id: "e1", caption: "Configured target", journey: "Request" },
      ],
      primary: [],
    };

    expect(presentation.modelInput.eligiblePrimary).toEqual([]);
    expect(presentation.modelInput.connections[0].state).toBe("zero-weight");
    expect(() => presentation.apply({ ...plan, primary: ["e1"] })).toThrow(
      "unsupported primary path",
    );
    expect(presentation.apply(plan).relationships[0]).toMatchObject({
      evidence: edge,
      primary: false,
    });
    expect(
      evidenceView({
        id: "fixture",
        label: "Fixture",
        resources,
        relationships: [edge],
        partial: false,
      }).relationships[0],
    ).toMatchObject({ evidence: edge, primary: false });

    const activeTarget = { ...resources[1], id: "weighted-active-target" };
    const active = {
      ...edge,
      id: "weighted-active-forward",
      target: activeTarget.id,
      settings: { weight: 100 },
    };
    const suggestion = suggestScanWorkloads({
      ...snapshot,
      resources: [...resources, activeTarget],
      relationships: [edge, active],
    }).find((workload) => workload.id === edge.source);
    expect(suggestion?.relationships).toEqual([edge, active]);
  });

  it("uses ELB names and forwarding labels on the fixture diagram", () => {
    const { resources, relationships } = reference();
    const first = resources[0];
    const edge = relationships[0];
    const arn = "arn:aws:elasticloadbalancing:eu-west-2:123456789012:";
    expect(
      resourceLabel({
        ...first,
        service: "elbv2",
        kind: "load-balancer",
        nativeId: arn + "loadbalancer/app/internal-orders/unique-id",
      }),
    ).toBe("internal-orders");
    expect(
      resourceLabel({
        ...first,
        service: "elbv2",
        kind: "target-group",
        nativeId: arn + "targetgroup/standby/unique-id",
      }),
    ).toBe("standby");
    const standby = {
      ...edge,
      qualifier: "listener/example/rule/default/forward/1",
      settings: { weight: 0 },
    };
    const view = evidenceView({
      id: "test",
      label: "Test",
      resources,
      relationships: [standby],
      partial: false,
    });
    expect(view.relationships[0].caption).toBe("Zero-weight target group");
    expect(view.relationships[0].evidence.qualifier).toBe(standby.qualifier);
  });

  it("rejects invented, duplicated, detached and redirected graph IDs", () => {
    const { selection, result } = reference();
    expect(() =>
      selection.apply({ ...result, nodes: [...result.nodes, "invented"] }),
    ).toThrow();
    expect(() =>
      selection.apply({
        ...result,
        connections: result.connections.map((edge) => ({ ...edge, id: "e1" })),
      }),
    ).toThrow();
    expect(() =>
      selection.apply({
        ...result,
        connections: result.connections.map((edge) => ({
          ...edge,
          target: "n9",
        })),
      }),
    ).toThrow();
    expect(() =>
      selection.apply({ ...result, evidence: ["f-invented"] }),
    ).toThrow();
    expect(() => selection.apply({ ...result, primary: ["e99"] })).toThrow();
  });
});
