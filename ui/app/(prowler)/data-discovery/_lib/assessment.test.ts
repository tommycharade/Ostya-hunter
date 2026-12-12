import { describe, it, expect } from "vitest";

import { coverageLabel, assessment, countLabel } from "./assessment";

describe("coverage", () => {
  it("labels singular and grouped occurrence counts", () => {
    expect(coverageLabel("FULL", { UK_NINO: 1 })).toBe("1 occurrence");
    expect(coverageLabel("PARTIAL", { UK_NINO: 1, UK_POSTCODE: 999 })).toBe(
      "1,000 occurrences",
    );
  });
  it("keeps unknown counts separate from zero", () => {
    expect(countLabel(undefined, "unit")).toBe("Unknown unit count");
    expect(countLabel(0, "unit")).toBe("0 units");
    expect(countLabel(1, "match", "matches")).toBe("1 match");
    expect(countLabel(2, "match", "matches")).toBe("2 matches");
  });
  it("does not imply a clean scan on incomplete coverage", () => {
    expect(coverageLabel("NONE", {})).toBe("Unassessed");
    expect(coverageLabel("FULL", {})).toBe("No matches in inspected content");
    expect(assessment("PARTIAL", "expected", {})).toBe("Unassessed");
  });
  it("recognizes violations in partial scans without approving missing coverage", () => {
    expect(assessment("PARTIAL", "prohibit", { UK_NINO: 2 })).toBe(
      "Policy violation",
    );
    expect(assessment("FULL", "expected", { UK_NINO: 2 })).toBe(
      "Within policy",
    );
  });
});
