import { describe, expect, it } from "vitest";

import { buildCanvasLayout } from "./canvas-layout";
import { parseArchitectureEvidence } from "./evidence";
import sample from "./sample-v1.json";
import { evidenceView, suggestScanWorkloads } from "./workloads";

describe("deployed configuration canvas", () => {
  it("keeps parallel routes and their original evidence in a bounded workspace", () => {
    const snapshot = parseArchitectureEvidence(structuredClone(sample));
    const selection = suggestScanWorkloads(snapshot)[0];
    const catalog = new Map(snapshot.resources.map((node) => [node.id, node]));
    const result = buildCanvasLayout(evidenceView(selection), catalog);

    expect(result.resources).toHaveLength(2);
    expect(result.relationships.map(({ evidence }) => evidence)).toEqual(
      snapshot.relationships,
    );
    expect(result.relationships[0].points).not.toBe(
      result.relationships[1].points,
    );
    expect(result.boundaries.map(({ label }) => label)).toEqual(["eu-west-2"]);
    expect(result.width).toBeGreaterThan(350);
  });
});
