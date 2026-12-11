import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildDeployedPresentation } from "./deployed-planner";
import { parseArchitectureEvidence } from "./evidence";
import {
  requestApprovedArchitectureModel,
  requestHostedPresentation,
} from "./hosted-architect";
import sample from "./sample-v1.json";

vi.mock("@aws-sdk/credential-provider-node", () => ({
  defaultProvider: () => async () => ({
    accessKeyId: "fixture-access-key",
    secretAccessKey: "fixture-secret-key",
  }),
}));

const request = vi.fn<typeof fetch>();
const projectId = "proj_abcdefghijklmnopqrst";
const modelId = "openai.gpt-6-luna";
const project = {
  id: projectId,
  arn: "arn:aws:bedrock-mantle:us-east-1:123456789012:project/" + projectId,
  status: "active",
  data_retention: { mode: "none" },
};
const model = {
  id: modelId,
  status: "available",
  data_retention: { mode: "none", source: "project", allowed_modes: ["none"] },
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
    request.mockReset();
    vi.stubEnv("OSTYA_ARCHITECT_BEDROCK_REGION", "us-east-1");
    vi.stubEnv("OSTYA_ARCHITECT_BEDROCK_RETENTION_MODE", undefined);
    vi.stubEnv("OSTYA_ARCHITECT_BEDROCK_PROJECT_ID", projectId);
    vi.stubGlobal("fetch", request);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("signs the pinned project request and returns only the validated plan", async () => {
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
    request.mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.startsWith("/v1/organization/projects/"))
        return Response.json(project);
      if (path.startsWith("/v1/models/")) return Response.json(model);
      return Response.json({
        status: "completed",
        output: [
          { type: "reasoning", summary: [{ text: "private reasoning" }] },
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: JSON.stringify(plan) }],
          },
        ],
      });
    });
    const signal = new AbortController().signal;
    const result = await requestHostedPresentation(presentation, { signal });
    expect(result).toMatchObject({
      plan,
      provider: "Amazon Bedrock",
      model: modelId,
      route: "us-east-1/bedrock-mantle/openai.gpt-6-luna",
    });
    expect(result.contractHash).toMatch(/^[a-f0-9]{64}$/);
    expect(
      request.mock.calls.slice(0, 2).every(([, options]) => !options?.body),
    ).toBe(true);
    const [url, options] = request.mock.calls[2];
    expect(url).toBe(
      "https://bedrock-mantle.us-east-1.api.aws/openai/v1/responses",
    );
    expect(options).toMatchObject({
      method: "POST",
      signal,
      redirect: "error",
    });
    const headers = new Headers(options?.headers);
    expect(headers.get("openai-project")).toBe(projectId);
    expect(headers.get("authorization")).toContain(
      "/us-east-1/bedrock-mantle/aws4_request",
    );
    const body = JSON.parse(String(options?.body));
    expect(body).toMatchObject({
      model: modelId,
      store: false,
      text: { format: { type: "json_schema", strict: true } },
    });
    expect(body).not.toHaveProperty("tools");
    expect(body.input).not.toContain(sample.source.accountId);
    expect(JSON.stringify(result)).not.toContain("private reasoning");
  });

  it("uses an explicitly configured default retention project", async () => {
    vi.stubEnv("OSTYA_ARCHITECT_BEDROCK_RETENTION_MODE", "default");
    request
      .mockResolvedValueOnce(
        Response.json({ ...project, data_retention: { mode: "default" } }),
      )
      .mockResolvedValueOnce(
        Response.json({
          ...model,
          data_retention: {
            mode: "default",
            source: "project",
            allowed_modes: ["default"],
          },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          status: "completed",
          output: [
            {
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: "{}" }],
            },
          ],
        }),
      );

    const result = await requestApprovedArchitectureModel(
      { instructions: "Example", payload: {}, schema: {}, name: "example" },
      { signal: new AbortController().signal },
    );

    expect(result).toMatchObject({ model: modelId, plan: {} });
    expect(request).toHaveBeenCalledTimes(3);
    const [, inference] = request.mock.calls[2];
    expect(JSON.parse(String(inference?.body))).toMatchObject({ store: false });
  });

  it.each([
    [{ ...project, data_retention: { mode: "inherit" } }, model],
    [
      { ...project, data_retention: { mode: "default" } },
      {
        ...model,
        data_retention: {
          mode: "default",
          source: "project",
          allowed_modes: ["default"],
        },
      },
    ],
    [
      project,
      {
        ...model,
        data_retention: { ...model.data_retention, allowed_modes: ["default"] },
      },
    ],
    [
      project,
      {
        ...model,
        data_retention: { ...model.data_retention, source: "account" },
      },
    ],
    [
      {
        ...project,
        arn: "arn:aws:bedrock:us-east-1:123456789012:project/" + projectId,
      },
      model,
    ],
  ])(
    "requires the named project and model to establish zero data retention",
    async (projectResponse, modelResponse) => {
      request.mockImplementation(async (url) =>
        Response.json(
          String(url).includes("/projects/") ? projectResponse : modelResponse,
        ),
      );
      await expect(
        requestHostedPresentation(projection(), {
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow("configured retention mode");
      expect(request).toHaveBeenCalledTimes(2);
      expect(
        request.mock.calls.every(([, options]) => options?.method === "GET"),
      ).toBe(true);
    },
  );

  it("rejects an unsupported retention setting before making a Bedrock request", async () => {
    vi.stubEnv("OSTYA_ARCHITECT_BEDROCK_RETENTION_MODE", "aws_review");
    await expect(
      requestHostedPresentation(projection(), {
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("retention mode is unsupported");
    expect(request).not.toHaveBeenCalled();
  });

  it("rejects the default project before making a Bedrock request", async () => {
    vi.stubEnv("OSTYA_ARCHITECT_BEDROCK_PROJECT_ID", "default");
    await expect(
      requestHostedPresentation(projection(), {
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("project is unavailable");
    expect(request).not.toHaveBeenCalled();
  });

  it("stops inference when cancelled during project verification", async () => {
    const controller = new AbortController();
    request.mockImplementation(async (url) => {
      if (String(url).includes("/projects/")) controller.abort();
      return Response.json(model);
    });
    await expect(
      requestHostedPresentation(projection(), { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(
      request.mock.calls.every(([, options]) => options?.method === "GET"),
    ).toBe(true);
  });

  it("passes cancellation to the Bedrock request and discards a late reply", async () => {
    const controller = new AbortController();
    request.mockImplementation(async (url, options) => {
      if (String(url).includes("/projects/")) return Response.json(project);
      if (String(url).includes("/models/")) return Response.json(model);
      expect(options?.signal).toBe(controller.signal);
      controller.abort();
      return Response.json({ status: "completed", output: [] });
    });
    await expect(
      requestHostedPresentation(projection(), { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(
      request.mock.calls.some(([, options]) => options?.method === "POST"),
    ).toBe(true);
  });
});
