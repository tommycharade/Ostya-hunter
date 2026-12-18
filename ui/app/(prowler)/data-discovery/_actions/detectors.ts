"use server";
import { z } from "zod";

import { auth } from "@/auth.config";
import { requestAgent } from "@/lib/architecture/agent-request";

import {
  detector,
  draft,
  draftPrompt,
  testResult,
  preview,
  publication,
  type Preview,
  type Publication,
} from "../_lib/detectors";

async function tenant(scope: string) {
  const session = await auth();
  if (
    session?.tenantId &&
    session.userId &&
    !session.error &&
    scope === session.tenantId + ":" + session.userId
  )
    return session.tenantId;
  return null;
}

const resource = z
  .object({
    type: z.literal("discovery-detectors"),
    id: z.uuid(),
    attributes: z.record(z.string(), z.unknown()),
  })
  .transform(({ id, attributes }) => detector.parse({ ...attributes, id }));

export async function listDetectors(scope: string) {
  try {
    const id = await tenant(scope);
    if (!id) return null;
    const response = await requestAgent("data-discovery/detectors");
    if (!response.ok) return null;
    const body = await response.json();
    if (body.meta?.tenant !== id || (await tenant(scope)) !== id) return null;
    return z.array(resource).parse(body.data);
  } catch {
    return null;
  }
}

async function send(scope: string, path: string, attributes: object) {
  const id = await tenant(scope);
  if (!id) return null;
  const response = await requestAgent("data-discovery/" + path, "POST", {
    data: { type: "discovery-sources", attributes },
  });
  if (!response.ok || (await tenant(scope)) !== id) return null;
  const json = await response.json();
  return { id, json };
}

export async function draftDetector(scope: string, description: string) {
  try {
    const result = await send(scope, "draft-detector", {
      description: draftPrompt.parse(description),
    });
    const data = result?.json.data;
    if (
      !result ||
      data?.id !== result.id ||
      data.type !== "discovery-detector-drafts"
    )
      return null;
    return draft.parse(data.attributes);
  } catch {
    return null;
  }
}

export async function testDetector(scope: string, input: Preview) {
  try {
    const parsed = preview.parse(input);
    const result = await send(scope, "test-detector", parsed);
    const data = result?.json.data;
    if (
      !result ||
      data?.id !== result.id ||
      data.type !== "discovery-detector-tests"
    )
      return null;
    const { counts, spans } = testResult.parse(data.attributes);
    if (
      counts.length !== parsed.samples.length ||
      spans.length !== counts.length
    )
      return null;
    for (let index = 0; index < spans.length; index++) {
      const row = spans[index];
      const size = Array.from(parsed.samples[index]).length;
      if (
        row.length !== counts[index] ||
        row.some(
          ([start, end], i) =>
            start >= end || end > size || (i > 0 && start < row[i - 1][1]),
        )
      )
        return null;
    }
    return { counts, spans };
  } catch {
    return null;
  }
}

export async function publishDetector(scope: string, input: Publication) {
  try {
    const result = await send(
      scope,
      "publish-detector",
      publication.parse(input),
    );
    if (!result || result.json.meta?.tenant !== result.id) return null;
    return resource.parse(result.json.data);
  } catch {
    return null;
  }
}
