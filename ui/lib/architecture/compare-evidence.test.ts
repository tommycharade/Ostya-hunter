import { describe, expect, it } from "vitest";

import { compareEvidenceSnapshots } from "./compare-evidence";
import { parseArchitectureEvidence } from "./evidence";
import sample from "./sample-v1.json";

describe("architecture snapshot comparison", () => {
  it("requires a successful matching read before confirming removal", () => {
    const earlier = parseArchitectureEvidence(structuredClone(sample));
    const later = structuredClone(earlier);
    later.resources = [];
    later.relationships = [];
    later.evidence = [];
    const read =
      later.coverage.find((item) => item.id === "sqs-collected") ??
      later.coverage.find(
        (item) => item.service === "sqs" && item.status === "collected",
      )!;
    read.status = "empty";
    read.count = 0;
    expect(
      compareEvidenceSnapshots(earlier, later)?.resources.map(
        (resource) => resource.outcome,
      ),
    ).toEqual(["removed", "removed"]);

    read.status = "denied";
    delete read.count;
    expect(
      compareEvidenceSnapshots(earlier, later)?.resources.map(
        (resource) => resource.outcome,
      ),
    ).toEqual(["coverage", "coverage"]);
  });

  it("records a tracing change only when both scans saved the value", () => {
    const earlier = parseArchitectureEvidence(structuredClone(sample));
    earlier.source.services.push("lambda");
    earlier.coverage.push({
      id: "lambda-read",
      region: "eu-west-2",
      service: "lambda",
      source: "provider",
      operation: "ListFunctions",
      status: "collected",
    });
    earlier.evidence.push({
      id: "lambda-fact",
      readId: "lambda-read",
      digest: "a".repeat(64),
    });
    const lambda = {
      id: "lambda-fixture",
      accountId: earlier.source.accountId,
      region: "eu-west-2",
      service: "lambda",
      kind: "function",
      nativeId: "fixture-trace-anchor",
      evidence: ["lambda-fact"],
      tracingMode: "active" as const,
    };
    earlier.resources.push(lambda);
    const later = structuredClone(earlier);
    later.resources[later.resources.length - 1].tracingMode = "pass-through";

    expect(compareEvidenceSnapshots(earlier, later)?.resources).toMatchObject([
      { id: lambda.id, outcome: "changed" },
    ]);

    delete earlier.resources[earlier.resources.length - 1].tracingMode;
    expect(compareEvidenceSnapshots(earlier, later)?.resources).toMatchObject([
      { id: lambda.id, outcome: "coverage" },
    ]);
  });

  it("rejects unrelated connections and classifies changes by stable edge identity", () => {
    const earlier = parseArchitectureEvidence(structuredClone(sample));
    const changed = structuredClone(earlier);
    changed.relationships[1].settings = { maxReceiveCount: 8 };
    expect(
      compareEvidenceSnapshots(earlier, changed)?.relationships,
    ).toMatchObject([{ outcome: "changed" }]);
    changed.source.connectionId = "22222222-2222-2222-2222-222222222222";
    expect(compareEvidenceSnapshots(earlier, changed)).toBeNull();
  });
});
