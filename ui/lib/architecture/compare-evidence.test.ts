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
