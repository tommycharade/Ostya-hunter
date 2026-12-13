import { NextResponse } from "next/server";

import { apiBaseUrl, getAuthHeaders } from "@/lib";
import { reviewId } from "@/lib/architecture/threat-review";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ jobId: string }> },
) {
  const { jobId } = await params;
  if (reviewId.safeParse(jobId).success) {
    try {
      const response = await fetch(
        `${apiBaseUrl}/agent-jobs/${jobId}/artifact`,
        {
          headers: await getAuthHeaders(),
          cache: "no-store",
          redirect: "manual",
        },
      );
      if (
        response.status === 200 &&
        response.headers.get("content-type")?.split(";")[0] ===
          "application/json"
      ) {
        return new NextResponse(response.body, {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Content-Disposition": `attachment; filename="agent-${jobId}.json"`,
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
    } catch {
      // Give expired and inaccessible artifacts the same response.
    }
  }
  return new NextResponse("Assessment artifact unavailable.", {
    status: 404,
    headers: { "Cache-Control": "private, no-store" },
  });
}
