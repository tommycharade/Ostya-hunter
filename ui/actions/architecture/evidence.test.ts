import { describe, expect, it, vi } from "vitest";

import fixture from "@/lib/architecture/sample-v1.json";

import { getScanArchitectureEvidence } from "./evidence";

vi.mock("@/lib", () => ({
  apiBaseUrl: "http://api.local/api/v1",
  getAuthHeaders: async () => ({ Authorization: "Bearer test-fixture" }),
}));

const scope = fixture.source.scanId;
const revision = "00000000-0000-4000-a000-000000000010";

function apiFixture(payload: unknown) {
  return {
    data: {
      type: "architecture-snapshots",
      id: revision,
      attributes: { digest: "0".repeat(64), payload },
    },
  };
}

describe("the architecture evidence server action", () => {
  it("loads the exact authenticated revision", async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValue(Response.json(apiFixture(fixture)));
    vi.stubGlobal("fetch", mockFetch);
    const result = await getScanArchitectureEvidence(scope, revision);
    expect(result?.id).toBe(revision);
    expect(result?.evidence.relationships).toHaveLength(2);
    expect(mockFetch).toHaveBeenCalledWith(
      `http://api.local/api/v1/scans/${scope}/architecture-evidence/${revision}`,
      expect.objectContaining({
        headers: { Authorization: "Bearer test-fixture" },
        cache: "no-store",
      }),
    );
  });

  it("fails closed if the response belongs to another scan", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json(apiFixture(fixture))),
    );
    await expect(getScanArchitectureEvidence(revision)).rejects.toThrow();
  });

  it("keeps missing and inaccessible evidence indistinguishable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 404 })),
    );
    expect(await getScanArchitectureEvidence(scope)).toBeNull();
  });
});
