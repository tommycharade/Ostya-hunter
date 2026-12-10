import { describe, expect, it } from "vitest";

import { parseArchitectureEvidence } from "./evidence";
import fixture from "./sample-v1.json";

describe("architecture evidence v1", () => {
  it("retains both routes and every collection result", () => {
    const snapshot = parseArchitectureEvidence(fixture);
    expect(snapshot.relationships).toHaveLength(2);
    expect(new Set(snapshot.relationships.map((edge) => edge.id)).size).toBe(2);
    expect(snapshot.coverage.map((read) => read.status)).toEqual([
      "collected",
      "empty",
      "unsupported",
      "denied",
      "failed",
      "skipped",
    ]);
  });

  it("rejects cross-account nodes and unresolved endpoints", () => {
    const snapshot = structuredClone(fixture);
    snapshot.resources[0].accountId = "000000000001";
    expect(() => parseArchitectureEvidence(snapshot)).toThrow();
    const unresolved = structuredClone(fixture);
    unresolved.relationships[0].target = "missing";
    expect(() => parseArchitectureEvidence(unresolved)).toThrow();
  });
});
