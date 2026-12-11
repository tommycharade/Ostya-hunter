import { createHash } from "node:crypto";

import { z } from "zod";

import {
  type buildDeployedPresentation,
  deployedPlannerInstructions,
  deployedPlannerVersion,
} from "./deployed-planner";

// Match the reviewed default hosted route in Ostya Architect 776af99.
const model = "openai/gpt-5.6-luna-20260709";
const responseModel = "openai/gpt-5.6-luna";
const provider = "Azure";
const route = "azure/eu";
const origin = "https://openrouter.ai/api/v1";
const price = { prompt: 0.22, completion: 1.32 };
const maxOutputTokens = 2048;
const maxPromptBytes = 24 * 1024;
const maximumMetadataBytes = 4 * 1024 * 1024;

const endpoint = z.object({
  tag: z.string(),
  provider_name: z.string(),
  model_id: z.string().optional(),
  name: z.string().optional(),
  status: z.number().optional(),
  safety_retention: z.boolean().optional(),
  supported_parameters: z.array(z.string()).optional(),
  pricing: z
    .object({
      prompt: z.string(),
      completion: z.string(),
      request: z.string().optional(),
      input_cache_write: z.string().optional(),
    })
    .optional(),
});
const modelCatalog = z.object({
  data: z.object({ endpoints: z.array(endpoint) }),
});
const retentionCatalog = z.object({ data: z.array(endpoint) });
const completion = z.object({
  model: z.enum([model, responseModel]),
  provider: z.literal(provider),
  choices: z
    .array(
      z.object({
        finish_reason: z.literal("stop"),
        message: z.object({
          content: z.string().max(20_000),
          refusal: z.null().optional(),
        }),
      }),
    )
    .length(1),
});

export class ArchitectRouteUnavailable extends Error {}

function available(item: z.infer<typeof endpoint>) {
  const prompt = Number(item.pricing?.prompt);
  const output = Number(item.pricing?.completion);
  const cacheWrite = Number(item.pricing?.input_cache_write ?? 0);
  return (
    item.tag === route &&
    item.provider_name === provider &&
    item.status === 0 &&
    item.supported_parameters?.includes("structured_outputs") &&
    item.supported_parameters.includes("reasoning") &&
    (item.supported_parameters.includes("max_completion_tokens") ||
      item.supported_parameters.includes("max_tokens")) &&
    prompt > 0 &&
    prompt <= price.prompt / 1e6 &&
    output > 0 &&
    output <= price.completion / 1e6 &&
    cacheWrite >= 0 &&
    cacheWrite <= (price.prompt * 1.25) / 1e6 &&
    Number(item.pricing?.request ?? 0) === 0
  );
}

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
  {
    key,
    signal,
    fetcher = fetch,
  }: { key: string; signal: AbortSignal; fetcher?: typeof fetch },
) {
  const headers = {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
  };
  const request = (path: string, body?: string) =>
    fetcher(origin + path, {
      headers,
      signal,
      redirect: "error",
      cache: "no-store",
      ...(body ? { method: "POST", body } : {}),
    });

  const [catalogResponse, retentionResponse] = await Promise.all([
    request(`/models/${model}/endpoints`),
    request("/endpoints/zdr"),
  ]);
  if (!catalogResponse.ok || !retentionResponse.ok) {
    throw new ArchitectRouteUnavailable(
      "The approved Architect route is unavailable.",
    );
  }

  const endpoints = modelCatalog.parse(
    await readBoundedJson(catalogResponse.body, maximumMetadataBytes),
  ).data.endpoints;
  const retention = retentionCatalog.parse(
    await readBoundedJson(retentionResponse.body, maximumMetadataBytes),
  ).data;
  const eligible = endpoints.find(available);
  const approved = retention.find(
    (item) =>
      item.tag === route &&
      item.provider_name === provider &&
      item.safety_retention === false &&
      (item.model_id === model ||
        (item.model_id === responseModel &&
          item.name === `${provider} | ${model}`)),
  );
  if (!eligible || !approved) {
    throw new ArchitectRouteUnavailable(
      "The pinned route does not meet the model contract.",
    );
  }

  const tokenLimit = eligible.supported_parameters?.includes(
    "max_completion_tokens",
  )
    ? "max_completion_tokens"
    : "max_tokens";
  const siblingRoutes = Array.from(
    new Set(
      [...endpoints, ...retention]
        .map((item) => item.tag)
        .filter((tag) => tag.startsWith(route + "/")),
    ),
  ).sort();
  const { schema } = input;
  const body = JSON.stringify({
    model,
    messages: [
      { role: "system", content: input.instructions },
      { role: "user", content: JSON.stringify(input.payload) },
    ],
    provider: {
      only: [route],
      ...(siblingRoutes.length ? { ignore: siblingRoutes } : {}),
      require_parameters: true,
      data_collection: "deny",
      zdr: true,
      allow_fallbacks: false,
      max_price: price,
    },
    reasoning: { effort: "low", exclude: true },
    [tokenLimit]: maxOutputTokens,
    response_format: {
      type: "json_schema",
      json_schema: { name: input.name, strict: true, schema },
    },
    stream: false,
  });
  if (Buffer.byteLength(body) > maxPromptBytes)
    throw new Error("Architecture selection exceeds the model input limit.");
  const response = await request("/chat/completions", body);
  if (!response.ok)
    throw new ArchitectRouteUnavailable(
      "The approved Architect route did not complete the request.",
    );
  const result = completion.parse(
    await readBoundedJson(response.body, 64 * 1024),
  );
  const plan: unknown = JSON.parse(result.choices[0].message.content);
  return {
    plan,
    model,
    provider,
    route,
    maxPromptBytes,
    maxOutputTokens,
    contractHash: createHash("sha256")
      .update(JSON.stringify({ eligible, approved, schema }))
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
