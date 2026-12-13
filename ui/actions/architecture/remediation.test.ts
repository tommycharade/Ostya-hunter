import { describe, expect, it, vi } from "vitest";

import { requestAgent } from "@/lib/architecture/agent-request";

import { getRemediationInput, submitRemediation } from "./remediation";

vi.mock("@/lib/architecture/agent-request", () => ({ requestAgent: vi.fn() }));

const id = "00000000-0000-4000-8000-000000000001";
const input = { design: id, revision: id, finding: id, key: id };

describe("remediation source errors", () => {
  it("explains a stale commit without exposing the raw API detail", async () => {
    // Given a registered branch which advanced after the source was approved.
    vi.mocked(requestAgent).mockResolvedValue(
      Response.json(
        {
          errors: [{ code: "stale-source-commit", detail: "Internal detail" }],
        },
        { status: 404 },
      ),
    );

    // When the user generates a patch.
    const response = await submitRemediation(input);

    // Then it asks for fresh approval without showing upstream detail.
    expect(response).toEqual({
      error: expect.stringMatching(
        /branch has moved.*approve.*source snapshot/i,
      ),
    });
    expect(JSON.stringify(response)).not.toContain("Internal detail");
  });

  it("keeps the stale source explanation when the drawer is opened afresh", async () => {
    // Given the API refused a stale source while loading the page.
    vi.mocked(requestAgent).mockResolvedValue(
      Response.json(
        { errors: [{ code: "stale-source-commit" }] },
        { status: 404 },
      ),
    );

    // When the page reads the source scope.
    const result = await getRemediationInput();

    // Then the drawer receives a specific message without a runnable scope.
    expect(result).toEqual({
      input: null,
      sourceIssue: expect.stringMatching(/branch has moved/i),
    });
  });

  it("keeps an ordinary inaccessible finding generic", async () => {
    // Given a scope which the caller cannot access.
    vi.mocked(requestAgent).mockResolvedValue(
      Response.json(
        { errors: [{ code: "not_found", detail: "Internal detail" }] },
        { status: 404 },
      ),
    );

    // When the user generates a patch.
    const result = await submitRemediation(input);

    // Then the UI does not attribute it to a stale commit.
    expect(result).toEqual({
      error: "The source mapping is unavailable for this finding.",
    });
  });
});
