import { Network } from "lucide-react";
import Link from "next/link";

import { getScans } from "@/actions/scans/scans";
import { Button, Card, CardContent, CardHeader } from "@/components/shadcn";
import { ContentLayout } from "@/components/shadcn/content-layout";
import type { ScanProps } from "@/types/scans";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const dates = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

export default async function AccountArchitecturePage({
  params,
  searchParams,
}: {
  params: Promise<{ providerId: string }>;
  searchParams: Promise<{ page?: string }>;
}) {
  const [{ providerId }, { page }] = await Promise.all([params, searchParams]);
  const current =
    typeof page === "string" && /^[1-9][0-9]{0,4}$/.test(page)
      ? Number(page)
      : 1;
  const result = uuid.test(providerId)
    ? await getScans({
        page: current,
        sort: "-inserted_at",
        pageSize: 20,
        filters: {
          "filter[provider]": providerId,
          "filter[architecture_available]": "true",
        },
      })
    : undefined;
  const scans = (Array.isArray(result?.data) ? result.data : []) as ScanProps[];
  const nextPage = (index: number) => `?page=${index}`;
  const latest = current === 1 ? scans[0] : undefined;

  return (
    <ContentLayout title="Account architecture" icon={<Network />}>
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap justify-between gap-2">
          <Button asChild variant="outline">
            <Link href="/providers">Back to providers</Link>
          </Button>
          {latest && (
            <Button asChild>
              <Link href={`/scans/${latest.id}/architecture`}>
                Open latest architecture
              </Link>
            </Button>
          )}
        </div>
        <Card variant="base" padding="lg">
          <CardHeader>
            <h2>Scan history</h2>
          </CardHeader>
          <CardContent>
            {!scans.length && (
              <p className="text-text-neutral-secondary">
                Architecture evidence is unavailable. Choose a connected account
                with a completed scan.
              </p>
            )}
            <ul className="divide-border-neutral-secondary divide-y">
              {scans.map((scan) => {
                const label = scan.attributes.name || "Saved scan";
                const date =
                  scan.attributes.completed_at ?? scan.attributes.inserted_at;
                return (
                  <li
                    key={scan.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
                  >
                    <span className="break-words">{label}</span>
                    <span className="flex flex-wrap items-center gap-4">
                      {date && (
                        <time dateTime={date}>
                          {dates.format(new Date(date))} UTC
                        </time>
                      )}
                      <Link
                        className="underline"
                        href={`/scans/${scan.id}/architecture`}
                        aria-label={`Open architecture for ${label}`}
                      >
                        Open architecture
                      </Link>
                    </span>
                  </li>
                );
              })}
            </ul>
            {(current > 1 || scans.length === 20) && (
              <nav
                className="mt-4 flex gap-4 text-sm"
                aria-label="Scan history pages"
              >
                {current > 1 && (
                  <Link href={nextPage(current - 1)} className="underline">
                    Previous
                  </Link>
                )}
                {scans.length === 20 && (
                  <Link href={nextPage(current + 1)} className="underline">
                    Next
                  </Link>
                )}
              </nav>
            )}
          </CardContent>
        </Card>
      </div>
    </ContentLayout>
  );
}
