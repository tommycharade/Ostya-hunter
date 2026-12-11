import { describe, expect, it, vi } from "vitest";

import { buildDeployedPresentation } from "./deployed-planner";
import { parseArchitectureEvidence } from "./evidence";
import { requestHostedPresentation } from "./hosted-architect";
import sample from "./sample-v1.json";

const model = "openai/gpt-5.6-luna-20260709";
const endpoint = {
  tag: "azure/eu",
  provider_name: "Azure",
  status: 0,
  supported_parameters: [
    "structured_outputs",
    "reasoning",
    "max_completion_tokens",
  ],
  pricing: { prompt: "0.00000020", completion: "0.00000100" },
};
const zeroRetention = {
  tag: "azure/eu",
  provider_name: "Azure",
  safety_retention: false,
  model_id: model,
};

function projection() {
  const snapshot = parseArchitectureEvidence(structuredClone(sample));
  return buildDeployedPresentation(
    snapshot,
    snapshot.resources.map((node) => node.id),
    snapshot.relationships.map((edge) => edge.id),
  );
}

describe("approved hosted Architect route", () => {
  it("checks the catalogues and sends only the redacted selection under strict routing", async () => {
    const fetcher = vi.fn<typeof fetch>();
    fetcher.mockResolvedValueOnce(
      Response.json({ data: { endpoints: [endpoint] } }),
    );
    fetcher.mockResolvedValueOnce(Response.json({ data: [zeroRetention] }));
    const presentation = projection();
    const plan = {
      title: "Order queue",
      direction: "LR",
      nodes: presentation.modelInput.resources.map(({ id }) => id),
      connections: presentation.modelInput.connections.map(({ id }) => ({
        id,
        caption: "Redrive message",
        journey: "Queue delivery",
      })),
      primary: [],
    };
    fetcher.mockResolvedValueOnce(
      Response.json({
        model,
        provider: "Azure",
        choices: [
          {
            finish_reason: "stop",
            message: { content: JSON.stringify(plan), reasoning: "discard" },
          },
        ],
      }),
    );
    const result = await requestHostedPresentation(presentation, {
      key: "fixture-key",
      signal: new AbortController().signal,
      fetcher,
    });
    expect(result.plan).toEqual(plan);
    expect(result.contractHash).toMatch(/^[a-f0-9]{64}$/);
    const body = JSON.parse(String(fetcher.mock.calls[2][1]?.body));
    expect(body.provider).toMatchObject({
      only: ["azure/eu"],
      allow_fallbacks: false,
      require_parameters: true,
      data_collection: "deny",
      zdr: true,
    });
    expect(body.response_format.json_schema.strict).toBe(true);
    expect(body).not.toHaveProperty("tools");
    expect(JSON.stringify(body)).not.toContain(sample.source.accountId);
    expect(JSON.stringify(result)).not.toContain("discard");
  });

  it("makes no completion request when zero retention cannot be established", async () => {
    const fetcher = vi.fn<typeof fetch>();
    fetcher.mockResolvedValueOnce(
      Response.json({ data: { endpoints: [endpoint] } }),
    );
    fetcher.mockResolvedValueOnce(
      Response.json({ data: [{ ...zeroRetention, safety_retention: true }] }),
    );
    await expect(
      requestHostedPresentation(projection(), {
        key: "fixture-key",
        signal: new AbortController().signal,
        fetcher,
      }),
    ).rejects.toThrow("pinned route");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
