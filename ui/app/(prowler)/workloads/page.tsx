import { Tags } from "lucide-react";
import Link from "next/link";

import { listEditableDesigns } from "@/actions/architecture/designs";
import { WorkloadList } from "@/app/(prowler)/workloads/_components/workload-list";
import { Button, Card, CardContent, CardHeader } from "@/components/shadcn";
import { ContentLayout } from "@/components/shadcn/content-layout";

export default async function Workloads({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; deployed?: string }>;
}) {
  const query = await searchParams;
  const page =
    query.page && /^[1-9]\d{0,4}$/.test(query.page) ? Number(query.page) : 1;
  const result = await listEditableDesigns(page);
  return (
    <ContentLayout title="Workloads" icon={<Tags />}>
      <div className="flex min-w-0 flex-col gap-5">
        <WorkloadList
          page={
            query.deployed && /^[1-9]\d{0,5}$/.test(query.deployed)
              ? Number(query.deployed)
              : 1
          }
        />
        <Card variant="base" padding="lg">
          <CardHeader>
            <h2>Saved designs</h2>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline">
                <Link href="/scans">Find a source scan</Link>
              </Button>
              <Button asChild variant="outline">
                <Link href="/workloads/profiles">Architectural profiles</Link>
              </Button>
            </div>
            {!result ? (
              <p role="status">
                Saved designs are unavailable.{" "}
                <Link className="underline" href="/workloads">
                  Try again
                </Link>
              </p>
            ) : result.designs.length > 0 ? (
              <ul className="divide-border-neutral-secondary divide-y">
                {result.designs.map(
                  ({ id, attributes: { current_revision: revision } }) => (
                    <li key={id} className="py-3">
                      <Link
                        href={`/workloads/designs/${id}`}
                        className="font-medium break-words underline"
                      >
                        {revision.payload.name}
                      </Link>
                      <p className="text-text-neutral-secondary text-sm">
                        {revision.payload.graph.cloud === "azure"
                          ? "Azure"
                          : "AWS"}{" "}
                        · Revision {revision.number}
                      </p>
                    </li>
                  ),
                )}
              </ul>
            ) : (
              <p>
                Open a completed scan to create a design from its architecture
                evidence.
              </p>
            )}
            {(page > 1 || result?.more) && (
              <nav
                aria-label="Saved design pages"
                className="flex flex-wrap items-center gap-2"
              >
                {page > 1 && (
                  <Button asChild variant="outline">
                    <Link href={`/workloads?page=${page - 1}`}>Previous</Link>
                  </Button>
                )}
                <span>Page {page}</span>
                {result?.more && (
                  <Button asChild variant="outline">
                    <Link href={`/workloads?page=${page + 1}`}>Next</Link>
                  </Button>
                )}
              </nav>
            )}
          </CardContent>
        </Card>
      </div>
    </ContentLayout>
  );
}
