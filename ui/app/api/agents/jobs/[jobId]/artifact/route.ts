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
      const location = response.headers.get("Location");
      if (response.status === 303 && location) {
        const target = new URL(location);
        if (
          target.protocol === "https:" &&
          target.hostname.endsWith(".s3.eu-west-2.amazonaws.com")
        ) {
          return NextResponse.redirect(target, {
            status: 303,
            headers: { "Cache-Control": "private, no-store" },
          });
        }
      }
    } catch {
      // Give expired and inaccessible artifacts the same response.
    }
  }
  return new NextResponse("Assessment artifact unavailable.", { status: 404 });
}
