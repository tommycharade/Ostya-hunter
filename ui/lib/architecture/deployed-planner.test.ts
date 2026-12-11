import { describe, expect, it } from "vitest";

import { buildDeployedPresentation } from "./deployed-planner";
import { parseArchitectureEvidence } from "./evidence";
import sample from "./sample-v1.json";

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
