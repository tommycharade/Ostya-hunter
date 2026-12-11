import { createHash } from "node:crypto";

import {
  BedrockClient,
  GetModelInvocationLoggingConfigurationCommand,
  GetProjectCommand,
} from "@aws-sdk/client-bedrock";
import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ConverseCommandOutput,
} from "@ostya/bedrock-runtime";

import {
  type buildDeployedPresentation,
  deployedPlannerInstructions,
  deployedPlannerVersion,
} from "./deployed-planner";

const model = "openai.gpt-6-luna";
const modelId = `us.${model}`;
const allowedRegion = "us-east-1";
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
    !/^[a-zA-Z0-9_-]{1,64}$/.test(projectId)
  ) {
    throw new ArchitectRouteUnavailable(
      "The approved Bedrock project is unavailable.",
    );
  }

  const request = {
    modelId,
    projectIdentifier: projectId,
    system: [{ text: input.instructions }],
    messages: [
      {
        role: "user" as const,
        content: [{ text: JSON.stringify(input.payload) }],
      },
    ],
    inferenceConfig: { maxTokens: maxOutputTokens },
    additionalModelRequestFields: {
      reasoning: { effort: "low" },
      text: { format: { strict: true } },
    },
    outputConfig: {
      textFormat: {
        type: "json_schema" as const,
        structure: {
          jsonSchema: {
            name: input.name,
            schema: JSON.stringify(input.schema),
          },
        },
      },
    },
  };
  if (Buffer.byteLength(JSON.stringify(request)) > maxPromptBytes) {
    throw new Error("Architecture selection exceeds the model input limit.");
  }

  const control = new BedrockClient({
    region,
    maxAttempts: 1,
    ignoreConfiguredEndpointUrls: true,
  });
  const runtime = new BedrockRuntimeClient({
    region,
    maxAttempts: 1,
    ignoreConfiguredEndpointUrls: true,
  });
  const options = { abortSignal: signal };
  let result: ConverseCommandOutput;
  let projectArn: string;
  try {
    signal.throwIfAborted();
    const [project, logging] = await Promise.all([
      control.send(
        new GetProjectCommand({ projectIdentifier: projectId }),
        options,
      ),
      control.send(
        new GetModelInvocationLoggingConfigurationCommand({}),
        options,
      ),
    ]);
    signal.throwIfAborted();
    if (
      project.id !== projectId ||
      !project.arn ||
      project.status !== "active" ||
      project.dataRetention?.mode !== "none" ||
      logging.loggingConfig?.textDataDeliveryEnabled
    ) {
      throw new ArchitectRouteUnavailable(
        "The Bedrock project does not establish zero data retention.",
      );
    }
    projectArn = project.arn;
    result = await runtime.send(new ConverseCommand(request), options);
    signal.throwIfAborted();
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ArchitectRouteUnavailable) throw error;
    throw new ArchitectRouteUnavailable(
      "The approved Bedrock route is unavailable.",
    );
  } finally {
    control.destroy();
    runtime.destroy();
  }

  const content = result.output?.message?.content ?? [];
  const texts = content.flatMap((block) =>
    typeof block.text === "string" ? [block.text] : [],
  );
  if (
    result.stopReason !== "end_turn" ||
    result.output?.message?.role !== "assistant" ||
    texts.length !== 1 ||
    Buffer.byteLength(texts[0]) > 20_000
  ) {
    throw new Error(
      "The Bedrock model did not return a complete architecture plan.",
    );
  }
  const plan: unknown = JSON.parse(texts[0]);
  const route = `${region}/${modelId}`;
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
          retention: "none",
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
