import { requestDesignProposal } from "@/lib/architecture/design-chat";
import {
  ArchitectRouteUnavailable,
  readBoundedJson,
} from "@/lib/architecture/hosted-architect";
import { authorizeArchitectWorker } from "@/lib/architecture/internal-architect-auth";

export const runtime = "nodejs";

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
  try {
    const input = await readBoundedJson(request.body, 32 * 1024);
    const signal = AbortSignal.any([
      request.signal,
      AbortSignal.timeout(45_000),
    ]);
    return reply(await requestDesignProposal(input, { key, signal }), 200);
  } catch (error) {
    if (
      error instanceof ArchitectRouteUnavailable ||
      error instanceof DOMException ||
      error instanceof TypeError
    ) {
      return reply({ status: "unavailable" }, 503);
    }
    return reply({ status: "invalid-model-output" }, 502);
  }
}
