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

  it("accepts saved tracing modes only on Lambda functions", () => {
    const snapshot = structuredClone(fixture);
    snapshot.source.services.push("lambda");
    const lambda = {
      ...snapshot.resources[0],
      id: "lambda-fixture",
      service: "lambda",
      kind: "function",
      nativeId: "fixture-processor",
      tracingMode: "pass-through",
    };
    const payload = { ...snapshot, resources: [...snapshot.resources, lambda] };
    expect(
      parseArchitectureEvidence(payload).resources.at(-1)?.tracingMode,
    ).toBe("pass-through");
    lambda.kind = "queue";
    expect(() => parseArchitectureEvidence(payload)).toThrow();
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
