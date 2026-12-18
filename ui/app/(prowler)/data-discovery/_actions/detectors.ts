"use server";
import { z } from "zod";

import { auth } from "@/auth.config";
import { requestAgent } from "@/lib/architecture/agent-request";

import {
  detector,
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

export async function testDetector(scope: string, input: Preview) {
  try {
    const parsed = preview.parse(input);
    const result = await send(scope, "test-detector", parsed);
    if (!result || result.json.data?.id !== result.id) return null;
    return z
      .array(z.number().int().nonnegative())
      .length(parsed.samples.length)
      .parse(result.json.data.attributes.counts);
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
