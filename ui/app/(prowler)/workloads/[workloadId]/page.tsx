import { Network } from "lucide-react";
import Link from "next/link";

import { workloadDetails } from "@/actions/architecture/workloads";
import { WorkloadScreen } from "@/app/(prowler)/workloads/_components/workload-screen";
import { ContentLayout } from "@/components/shadcn/content-layout";

export default async function DeployedArchitecture({
  params,
  searchParams,
}: {
  params: Promise<{ workloadId: string }>;
  searchParams: Promise<{ environment?: string; focus?: string; at?: string }>;
}) {
  const { workloadId } = await params;
  const { environment, focus, at } = await searchParams;
  const app = await workloadDetails(workloadId, environment, at);
  return (
    <ContentLayout title="Architecture" icon={<Network />}>
      {app?.view ? (
        <WorkloadScreen
          key={[
            app.id,
            app.view.key,
            app.view.at,
            app.view.revision,
            focus,
          ].join("/")}
          app={app}
          initial={app.view}
          focus={focus}
        />
      ) : (
        <div className="grid gap-3 py-6" role="status">
          <h2 className="text-lg font-semibold">Architecture unavailable</h2>
          <p>
            Check your account access or choose a retained version of this
            workload.
          </p>
          <Link className="text-button-primary underline" href="/workloads">
            Return to Workloads
          </Link>
        </div>
      )}
    </ContentLayout>
  );
}
