import { createHash } from "node:crypto";

import { Sha256 } from "@aws-crypto/sha256-js";
import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { HttpRequest } from "@smithy/protocol-http";
import { SignatureV4 } from "@smithy/signature-v4";
import { z } from "zod";

import {
  type buildDeployedPresentation,
  deployedPlannerInstructions,
  deployedPlannerVersion,
} from "./deployed-planner";

const model = "openai.gpt-6-luna";
const allowedRegion = "us-east-1";
const endpoint = "bedrock-mantle.us-east-1.api.aws";
const signer = new SignatureV4({
  credentials: defaultProvider(),
  region: allowedRegion,
  service: "bedrock-mantle",
  sha256: Sha256,
});
const retentionMode = z.enum(["none", "default"]);
const projectSchema = z.object({
  id: z.string(),
  arn: z.string(),
  status: z.literal("active"),
  data_retention: z.object({ mode: retentionMode }),
});
const modelSchema = z.object({
  id: z.literal(model),
  status: z.literal("available"),
  data_retention: z.object({
    mode: retentionMode,
    source: z.literal("project"),
    allowed_modes: z.array(z.string()),
  }),
});
const responseSchema = z.object({
  status: z.literal("completed"),
  output: z.array(
    z.object({
      type: z.string(),
      role: z.string().optional(),
      content: z
        .array(
          z.object({
            type: z.string(),
            text: z.string().optional(),
          }),
        )
        .optional(),
    }),
  ),
});
const maxOutputTokens = 2048;
const maxPromptBytes = 24 * 1024;

export class ArchitectRouteUnavailable extends Error {}

export async function readBoundedJson(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<unknown> {
  if (!body) throw new Error("Missing JSON response.");
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        throw new Error("Architecture request exceeds its size limit.");
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    reader.releaseLock();
  }
}

async function requestBedrockJson(
  path: string,
  projectId: string,
  signal: AbortSignal,
  body?: string,
) {
  const request = await signer.sign(
    new HttpRequest({
      protocol: "https:",
      hostname: endpoint,
      method: body === undefined ? "GET" : "POST",
      path,
      headers: {
        host: endpoint,
        "openai-project": projectId,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body,
    }),
  );
  signal.throwIfAborted();
  const response = await fetch(`https://${endpoint}${path}`, {
    method: request.method,
    headers: request.headers,
    body,
    signal,
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new ArchitectRouteUnavailable(
      "The approved Bedrock route is unavailable.",
    );
  }
  return readBoundedJson(response.body, 128 * 1024);
}

export async function requestApprovedArchitectureModel(
  input: {
    instructions: string;
    payload: object;
    schema: object;
    name: string;
  },
  { signal }: { signal: AbortSignal },
) {
  const region = process.env.OSTYA_ARCHITECT_BEDROCK_REGION;
  const projectId = process.env.OSTYA_ARCHITECT_BEDROCK_PROJECT_ID;
  if (
    region !== allowedRegion ||
    !projectId ||
    !/^proj_[a-zA-Z0-9_-]{1,59}$/.test(projectId)
  ) {
    throw new ArchitectRouteUnavailable(
      "The approved Bedrock project is unavailable.",
    );
  }

  const retention = retentionMode.safeParse(
    process.env.OSTYA_ARCHITECT_BEDROCK_RETENTION_MODE ?? "none",
  );
  if (!retention.success) {
    throw new ArchitectRouteUnavailable(
      "The configured Bedrock retention mode is unsupported.",
    );
  }

  const body = JSON.stringify({
    model,
    instructions: input.instructions,
    input: JSON.stringify(input.payload),
    reasoning: { effort: "low" },
    store: false,
    max_output_tokens: maxOutputTokens,
    text: {
      format: {
        type: "json_schema",
        name: input.name,
        schema: input.schema,
        strict: true,
      },
    },
  });
  if (Buffer.byteLength(body) > maxPromptBytes) {
    throw new Error("Architecture selection exceeds the model input limit.");
  }

  let projectArn: string;
  let result: unknown;
  try {
    signal.throwIfAborted();
    const [projectResponse, modelResponse] = await Promise.all([
      requestBedrockJson(
        `/v1/organization/projects/${projectId}`,
        projectId,
        signal,
      ),
      requestBedrockJson(`/v1/models/${model}`, projectId, signal),
    ]);
    signal.throwIfAborted();
    const project = projectSchema.safeParse(projectResponse);
    const eligibility = modelSchema.safeParse(modelResponse);
    if (
      !project.success ||
      project.data.id !== projectId ||
      !new RegExp(
        `^arn:aws:bedrock-mantle:${region}:[0-9]{12}:project/${projectId}$`,
      ).test(project.data.arn) ||
      !eligibility.success ||
      project.data.data_retention.mode !== retention.data ||
      eligibility.data.data_retention.mode !== retention.data ||
      !eligibility.data.data_retention.allowed_modes.includes(retention.data)
    ) {
      throw new ArchitectRouteUnavailable(
        "The Bedrock project and model do not match the configured retention mode.",
      );
    }
    projectArn = project.data.arn;
    result = await requestBedrockJson(
      "/openai/v1/responses",
      projectId,
      signal,
      body,
    );
    signal.throwIfAborted();
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ArchitectRouteUnavailable) throw error;
    throw new ArchitectRouteUnavailable(
      "The approved Bedrock route is unavailable.",
    );
  }

  const decoded = responseSchema.parse(result);
  const messages = decoded.output.filter(({ type }) => type === "message");
  const content = messages[0]?.content ?? [];
  const text = content[0]?.text;
  if (
    messages.length !== 1 ||
    messages[0]?.role !== "assistant" ||
    content.length !== 1 ||
    content[0]?.type !== "output_text" ||
    typeof text !== "string" ||
    Buffer.byteLength(text) > 20_000
  ) {
    throw new Error(
      "The Bedrock model did not return a complete architecture plan.",
    );
  }

  const plan: unknown = JSON.parse(text);
  const route = `${region}/bedrock-mantle/${model}`;
  return {
    plan,
    model,
    provider: "Amazon Bedrock",
    route,
    maxPromptBytes,
    maxOutputTokens,
    contractHash: createHash("sha256")
      .update(
        JSON.stringify({
          route,
          projectArn,
          retention: retention.data,
          schema: input.schema,
        }),
      )
      .digest("hex"),
  };
}

export async function requestHostedPresentation(
  presentation: ReturnType<typeof buildDeployedPresentation>,
  options: Parameters<typeof requestApprovedArchitectureModel>[1],
) {
  const result = await requestApprovedArchitectureModel(
    {
      instructions: deployedPlannerInstructions,
      payload: presentation.modelInput,
      schema: presentation.modelSchema,
      name: "ostya_deployed",
    },
    options,
  );
  presentation.apply(result.plan);
  return { ...result, plannerVersion: deployedPlannerVersion };
}
