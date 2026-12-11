import { z } from "zod";

import {
  buildDeployedPresentation,
  deployedPageLimits,
} from "@/lib/architecture/deployed-planner";
import { parseArchitectureEvidence } from "@/lib/architecture/evidence";
import {
  ArchitectRouteUnavailable,
  readBoundedJson,
  requestHostedPresentation,
} from "@/lib/architecture/hosted-architect";
import { authorizeArchitectWorker } from "@/lib/architecture/internal-architect-auth";

export const runtime = "nodejs";

const requestSchema = z.strictObject({
  snapshot: z.unknown(),
  resourceIds: z.array(z.string()).min(1).max(deployedPageLimits.resources),
  relationshipIds: z.array(z.string()).max(deployedPageLimits.relationships),
});

function reply(body: object, status: number) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(request: Request) {
  if (!authorizeArchitectWorker(request))
    return reply({ status: "unavailable" }, 404);
  const key = process.env.OSTYA_ARCHITECT_OPENROUTER_KEY;
  if (!key) return reply({ status: "unavailable" }, 503);

  let presentation: ReturnType<typeof buildDeployedPresentation>;
  try {
    const { snapshot, resourceIds, relationshipIds } = requestSchema.parse(
      await readBoundedJson(request.body, 4 * 1024 * 1024 + 16 * 1024),
    );
    presentation = buildDeployedPresentation(
      parseArchitectureEvidence(snapshot),
      resourceIds,
      relationshipIds,
    );
  } catch {
    return reply({ status: "invalid-selection" }, 422);
  }

  try {
    const signal = AbortSignal.any([
      request.signal,
      AbortSignal.timeout(45_000),
    ]);
    const result = await requestHostedPresentation(presentation, {
      key,
      signal,
    });
    return reply(result, 200);
  } catch (error) {
    if (
      error instanceof ArchitectRouteUnavailable ||
      error instanceof TypeError ||
      (error instanceof DOMException &&
        ["TimeoutError", "AbortError"].includes(error.name))
    ) {
      return reply({ status: "unavailable" }, 503);
    }
    return reply({ status: "invalid-model-output" }, 502);
  }
}
