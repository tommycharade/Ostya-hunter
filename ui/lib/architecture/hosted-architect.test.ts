import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildDeployedPresentation } from "./deployed-planner";
import { parseArchitectureEvidence } from "./evidence";
import { requestHostedPresentation } from "./hosted-architect";
import sample from "./sample-v1.json";

const aws = vi.hoisted(() => ({ control: vi.fn(), inference: vi.fn() }));

vi.mock("@aws-sdk/client-bedrock", () => ({
  BedrockClient: class {
    send = aws.control;
    destroy() {}
  },
  GetProjectCommand: class {
    constructor(public input: unknown) {}
  },
  GetModelInvocationLoggingConfigurationCommand: class {},
}));

vi.mock("@ostya/bedrock-runtime", () => ({
  BedrockRuntimeClient: class {
    send = aws.inference;
    destroy() {}
  },
  ConverseCommand: class {
    constructor(public input: unknown) {}
  },
}));

const projectId = "proj_abcdefghijklmnopqrst";
const project = {
  id: projectId,
  arn: "arn:aws:bedrock:us-east-1:123456789012:project/" + projectId,
  status: "active",
  dataRetention: { mode: "none" },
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
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("OSTYA_ARCHITECT_BEDROCK_REGION", "us-east-1");
    vi.stubEnv("OSTYA_ARCHITECT_BEDROCK_PROJECT_ID", projectId);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("Unexpected HTTP request")),
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("renders a validated Bedrock response and keeps raw evidence and reasoning out of the result", async () => {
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
    aws.control.mockResolvedValueOnce(project).mockResolvedValueOnce({});
    aws.inference.mockResolvedValueOnce({
      stopReason: "end_turn",
      output: {
        message: {
          role: "assistant",
          content: [
            { reasoningContent: { text: "private reasoning" } },
            { text: JSON.stringify(plan) },
          ],
        },
      },
    });

    const signal = new AbortController().signal;
    const result = await requestHostedPresentation(presentation, { signal });
    expect(result).toMatchObject({
      plan,
      provider: "Amazon Bedrock",
      model: "openai.gpt-6-luna",
      route: "us-east-1/us.openai.gpt-6-luna",
    });
    expect(result.contractHash).toMatch(/^[a-f0-9]{64}$/);
    const [command, options] = aws.inference.mock.calls[0];
    expect(command.input.modelId).toBe("us.openai.gpt-6-luna");
    expect(command.input.projectIdentifier).toBe(projectId);
    expect(command.input.outputConfig.textFormat.type).toBe("json_schema");
    expect(command.input).not.toHaveProperty("toolConfig");
    expect(options.abortSignal).toBe(signal);
    expect(JSON.stringify(command.input.messages)).not.toContain(
      sample.source.accountId,
    );
    expect(JSON.stringify(result)).not.toContain("private reasoning");
  });

  it.each([
    [{ ...project, dataRetention: { mode: "inherit" } }, {}],
    [project, { loggingConfig: { textDataDeliveryEnabled: true } }],
  ])(
    "blocks inference when the project could retain payloads",
    async (retention, logging) => {
      aws.control
        .mockResolvedValueOnce(retention)
        .mockResolvedValueOnce(logging);
      await expect(
        requestHostedPresentation(projection(), {
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow("zero data retention");
      expect(aws.inference).not.toHaveBeenCalled();
    },
  );

  it("stops before inference when cancelled during project verification", async () => {
    const controller = new AbortController();
    aws.control
      .mockImplementationOnce(() => {
        controller.abort();
        return Promise.resolve(project);
      })
      .mockResolvedValueOnce({});
    await expect(
      requestHostedPresentation(projection(), { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(aws.inference).not.toHaveBeenCalled();
  });
});
