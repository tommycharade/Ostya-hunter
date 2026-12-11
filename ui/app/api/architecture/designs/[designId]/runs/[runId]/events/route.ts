import { readDesignRun } from "@/actions/architecture/design-runs";

export const runtime = "nodejs";

const labels = {
  queued: "The design request is queued.",
  running: "The Architect is reviewing this design.",
  ready: "A design revision was saved.",
  failed: "The Architect could not save a revision.",
  cancelled: "The design request was cancelled.",
};

export async function GET(
  request: Request,
  context: { params: Promise<{ designId: string; runId: string }> },
) {
  const ids = await context.params;
  const initial = await readDesignRun(ids.designId, ids.runId);
  if (!initial) return new Response(null, { status: 404 });
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let current = initial;
      const deadline = Date.now() + 85_000;
      let last = "";
      try {
        while (current && Date.now() < deadline && !request.signal.aborted) {
          const { state, result_revision_id, failure_code } =
            current.attributes;
          const next = JSON.stringify({
            state,
            text: labels[state],
            revision: result_revision_id,
            reason: failure_code,
          });
          if (next !== last)
            controller.enqueue(encoder.encode(`data: ${next}\n\n`));
          last = next;
          if (state !== "queued" && state !== "running") break;
          await new Promise((resolve) => setTimeout(resolve, 1500));
          if (!request.signal.aborted) {
            const latest = await readDesignRun(ids.designId, ids.runId);
            if (!latest) break;
            current = latest;
          }
        }
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
