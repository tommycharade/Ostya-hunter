import { Tag } from "lucide-react";
import Link from "next/link";

import { getFindingById } from "@/actions/findings/findings";
import { FindingDetailDrawer } from "@/components/findings/table/finding-detail-drawer";
import { Button, Card, CardContent, CardHeader } from "@/components/shadcn";
import { ContentLayout } from "@/components/shadcn/content-layout";
import { expandFindingWithRelationships } from "@/lib/finding-detail";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export default async function FindingDetailPage({
  params,
}: {
  params: Promise<{ findingId: string }>;
}) {
  const { findingId } = await params;
  const result = uuid.test(findingId)
    ? await getFindingById(findingId, "resources,scan.provider")
    : undefined;
  const finding = expandFindingWithRelationships(result);

  return (
    <ContentLayout title="Finding detail" icon={<Tag />}>
      <div className="flex min-w-0 flex-col items-start gap-4">
        <Button asChild variant="outline">
          <Link href="/findings">Back to findings</Link>
        </Button>
        <Card variant="base" padding="lg" className="w-full">
          {!finding ? (
            <>
              <CardHeader>
                <h2>Finding unavailable</h2>
              </CardHeader>
              <CardContent>
                Open the scan findings to review the records still available to
                you.
              </CardContent>
            </>
          ) : (
            <FindingDetailDrawer finding={finding} inline />
          )}
        </Card>
      </div>
    </ContentLayout>
  );
}
