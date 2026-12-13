import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "./route";

const { model } = vi.hoisted(() => ({ model: vi.fn() }));
vi.mock("@/lib/architecture/approved-bedrock", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/architecture/approved-bedrock")
  >()),
  requestApprovedBedrockModel: model,
}));
const token = "workload-route-test".repeat(2);
const graph = {
  resources: [
    { id: "n1", service: "s3", kind: "bucket", globalScope: false },
    {
      id: "n2",
      service: "cloudfront",
      kind: "distribution",
      globalScope: true,
    },
  ],
  relationships: [{ id: "e1", source: "n2", target: "n1", kind: "request" }],
};
function request(payload: unknown, authorized = true) {
  return POST(
    new Request("http://localhost/api/internal/architect/workload", {
      method: "POST",
      headers: authorized ? { authorization: "Bearer " + token } : {},
      body: JSON.stringify(payload),
    }),
  );
}
describe("workload presentation", () => {
  beforeEach(() => vi.stubEnv("OSTYA_ARCHITECT_INTERNAL_TOKEN", token));
  it("rejects unauthenticated requests and unexpected evidence before model access", async () => {
    expect((await request(graph, false)).status).toBe(404);
    const privateGraph = {
      ...graph,
      resources: [
        { ...graph.resources[0], nativeId: "customer-reports" },
        graph.resources[1],
      ],
    };
    expect((await request(privateGraph)).ok).toBe(false);
    expect(model).not.toHaveBeenCalled();
  });
  it("validates the returned plan and sends only temporary aliases and type information", async () => {
    const plan = {
      title: "Portal",
      direction: "LR",
      nodes: ["n2", "n1"],
      connections: [{ id: "e1", caption: "Reads", journey: "Request" }],
      primary: ["e1"],
    };
    model.mockResolvedValueOnce({ plan });
    const response = await request(graph);
    expect(response.status).toBe(200);
    expect((await response.json()).plan).toEqual(plan);
    expect(model.mock.calls[0][0].payload.resources).toEqual([
      { id: "n1", type: "S3 bucket", placement: "regional" },
      { id: "n2", type: "CloudFront", placement: "global" },
    ]);
    model.mockResolvedValueOnce({ plan: { ...plan, nodes: ["n1", "n3"] } });
    expect((await request(graph)).ok).toBe(false);
  });
});
