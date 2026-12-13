import { z } from "zod";

import {
  buildDeployedPresentation,
  deployedPageLimits,
} from "@/lib/architecture/deployed-planner";
import {
  readBoundedJson,
  requestHostedPresentation,
} from "@/lib/architecture/hosted-architect";
import { authorizeArchitectWorker } from "@/lib/architecture/internal-architect-auth";

const alias = z.string().regex(/^n[1-9][0-9]?$/);
const input = z.strictObject({
  resources: z
    .array(
      z.strictObject({
        id: alias,
        service: z.string().max(80),
        kind: z.string().max(100),
        globalScope: z.boolean(),
      }),
    )
    .min(1)
    .max(deployedPageLimits.resources),
  relationships: z
    .array(
      z.strictObject({
        id: z.string().regex(/^e[1-9][0-9]?$/),
        source: alias,
        target: alias,
        kind: z.enum([
          "request",
          "event",
          "observed",
          "failure",
          "placement",
          "configuration",
        ]),
      }),
    )
    .max(deployedPageLimits.relationships),
});
export async function POST(request: Request) {
  if (!authorizeArchitectWorker(request))
    return new Response(null, { status: 404 });
  try {
    const raw = input.parse(await readBoundedJson(request.body, 32 * 1024));
    const resources = raw.resources.map((n) => ({
      id: n.id,
      service: n.service,
      kind: n.kind,
      accountId: "",
      nativeId: n.id,
      region: n.globalScope ? "global" : "regional",
      evidence: [],
    }));
    const relationships = raw.relationships.map((e) => ({
      ...e,
      qualifier: "",
      evidence: [],
    }));
    const presentation = buildDeployedPresentation(
      { resources, relationships },
      resources.map((n) => n.id),
      relationships.map((e) => e.id),
    );
    const result = await requestHostedPresentation(presentation, {
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(45000)]),
    });
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return new Response(null, { status: 503 });
  }
}
