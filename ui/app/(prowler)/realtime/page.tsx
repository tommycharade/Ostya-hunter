import { Radar } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";

import { Coverage } from "@/app/(prowler)/realtime/_components/aws-coverage";
import { RealtimeDashboard } from "@/app/(prowler)/realtime/_components/dashboard/realtime-dashboard";
import { RealtimeDashboardSkeleton } from "@/app/(prowler)/realtime/_components/dashboard/realtime-dashboard-skeleton";
import type { RealtimeSearchParams } from "@/app/(prowler)/realtime/_lib/routes";
import { ContentLayout } from "@/components/shadcn/content-layout";
import { isCloud } from "@/lib/shared/env";

import { getTimeline } from "../alerts/_actions/operations";
import { DetectionTimeline } from "../alerts/_components/detection-timeline";

interface RealtimePageProps {
  searchParams: Promise<RealtimeSearchParams>;
}

export default async function RealtimePage({
  searchParams,
}: RealtimePageProps) {
  const { notice, from } = await searchParams;
  const origin =
    typeof from === "string" && /^[1-9][0-9]{0,5}$/.test(from)
      ? Number(from)
      : 1;
  if (typeof notice === "string") {
    const history = await getTimeline(notice);
    return (
      <ContentLayout title="Realtime" icon={<Radar />}>
        <section className="mx-auto flex w-full max-w-5xl min-w-0 flex-col gap-4">
          <Link
            className="text-text-primary text-sm underline"
            href={
              history
                ? `/alerts/inbox?page=${origin}#notice-${encodeURIComponent(notice)}`
                : "/alerts/inbox"
            }
          >
            Back to inbox
          </Link>
          {history && history.state !== "legacy" ? (
            <DetectionTimeline
              id={notice}
              data={history}
              from={origin}
              realtime
            />
          ) : (
            <p role="alert">
              Detection unavailable. Check your organisation and permissions.
            </p>
          )}
        </section>
      </ContentLayout>
    );
  }
  if (!isCloud()) {
    return (
      <ContentLayout title="Realtime" icon={<Radar />}>
        <Suspense fallback={<p role="status">Checking AWS coverage…</p>}>
          <Coverage />
        </Suspense>
      </ContentLayout>
    );
  }
  const params = await searchParams;

  return (
    <ContentLayout title="Realtime" icon={<Radar />}>
      <Suspense fallback={<RealtimeDashboardSkeleton />}>
        <RealtimeDashboard searchParams={params} />
      </Suspense>
    </ContentLayout>
  );
}
