import { Network } from "lucide-react";
import Link from "next/link";

import { getScanArchitectureEvidence } from "@/actions/architecture/evidence";
import { Button, Card, CardContent, CardHeader } from "@/components/shadcn";
import { ContentLayout } from "@/components/shadcn/content-layout";
import { compareEvidenceSnapshots } from "@/lib/architecture/compare-evidence";
import { resourceLabel } from "@/lib/architecture/workloads";

const changeLabels = {
  added: "Added",
  removed: "Removed",
  changed: "Changed",
  coverage: "Coverage difference",
} as const;
const limit = 60;
const tracingLabels = {
  active: "Active",
  "pass-through": "Pass-through",
} as const;

export default async function CompareArchitectureScans({
  params,
  searchParams,
}: {
  params: Promise<{ providerId: string }>;
  searchParams: Promise<{
    older?: string;
    newer?: string;
    olderVersion?: string;
    newerVersion?: string;
  }>;
}) {
  const [{ providerId }, query] = await Promise.all([params, searchParams]);
  const [older, newer] =
    query.older && query.newer && query.older !== query.newer
      ? await Promise.all([
          getScanArchitectureEvidence(query.older, query.olderVersion),
          getScanArchitectureEvidence(query.newer, query.newerVersion),
        ])
      : [null, null];
  const comparison =
    older?.evidence.source.connectionId === providerId &&
    newer?.evidence.source.connectionId === providerId
      ? compareEvidenceSnapshots(older.evidence, newer.evidence)
      : null;
  const evidenceLinks = (resources: string[], side: "older" | "newer") => {
    const record = side === "older" ? older : newer;
    if (!record) return "#";
    const params = new URLSearchParams({ version: record.id });
    for (const resource of resources) params.append("resource", resource);
    return `/scans/${record.evidence.source.scanId}/architecture?${params}`;
  };

  return (
    <ContentLayout title="Compare architecture scans" icon={<Network />}>
      <div className="flex min-w-0 flex-col gap-4">
        <div>
          <Button asChild variant="outline">
            <Link href={`/providers/${providerId}/architecture`}>
              Back to scan history
            </Link>
          </Button>
        </div>
        {!comparison ? (
          <Card variant="base" padding="lg">
            <CardHeader>
              <h2>Comparison unavailable</h2>
            </CardHeader>
            <CardContent>
              Choose two accessible scans with compatible coverage from this
              account.
            </CardContent>
          </Card>
        ) : (
          <>
            <div className="flex flex-wrap gap-3 text-sm">
              <Link className="underline" href={evidenceLinks([], "older")}>
                Open earlier snapshot
              </Link>
              <Link className="underline" href={evidenceLinks([], "newer")}>
                Open later snapshot
              </Link>
            </div>
            <Card variant="base" padding="lg">
              <CardHeader>
                <h2>Deployed resource changes</h2>
              </CardHeader>
              <CardContent>
                {!comparison.resources.length && (
                  <p>Recorded resources match.</p>
                )}
                <ul className="divide-border-neutral-secondary divide-y">
                  {comparison.resources.slice(0, limit).map((change) => (
                    <li
                      key={change.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                    >
                      <div className="min-w-0">
                        <p className="break-words">
                          {changeLabels[change.outcome]} ·{" "}
                          {resourceLabel(change.after ?? change.before!)}
                        </p>
                        {change.before &&
                          change.after &&
                          change.before.tracingMode !==
                            change.after.tracingMode && (
                            <p className="text-text-neutral-secondary">
                              Tracing mode ·{" "}
                              {change.before.tracingMode
                                ? tracingLabels[change.before.tracingMode]
                                : "Unrecorded"}{" "}
                              →{" "}
                              {change.after.tracingMode
                                ? tracingLabels[change.after.tracingMode]
                                : "Unrecorded"}
                            </p>
                          )}
                      </div>
                      <span className="flex gap-2">
                        {change.before && (
                          <Link
                            className="underline"
                            href={evidenceLinks([change.id], "older")}
                          >
                            Earlier evidence
                          </Link>
                        )}
                        {change.after && (
                          <Link
                            className="underline"
                            href={evidenceLinks([change.id], "newer")}
                          >
                            Later evidence
                          </Link>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
                {comparison.resources.length > limit && (
                  <p className="mt-2 text-sm">
                    Showing {limit} of {comparison.resources.length} resource
                    changes.
                  </p>
                )}
              </CardContent>
            </Card>
            <Card variant="base" padding="lg">
              <CardHeader>
                <h2>Deployed relationship changes</h2>
              </CardHeader>
              <CardContent>
                {!comparison.relationships.length && (
                  <p>Recorded relationships match.</p>
                )}
                <ul className="divide-border-neutral-secondary divide-y">
                  {comparison.relationships.slice(0, limit).map((change) => (
                    <li
                      key={change.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                    >
                      <p className="break-all">
                        {changeLabels[change.outcome]} ·{" "}
                        {change.after?.qualifier ?? change.before?.qualifier}
                      </p>
                      <span className="flex gap-2">
                        {change.before && (
                          <Link
                            className="underline"
                            href={evidenceLinks(
                              [change.before.source, change.before.target],
                              "older",
                            )}
                          >
                            Earlier evidence
                          </Link>
                        )}
                        {change.after && (
                          <Link
                            className="underline"
                            href={evidenceLinks(
                              [change.after.source, change.after.target],
                              "newer",
                            )}
                          >
                            Later evidence
                          </Link>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
                {comparison.relationships.length > limit && (
                  <p className="mt-2 text-sm">
                    Showing {limit} of {comparison.relationships.length}{" "}
                    relationship changes.
                  </p>
                )}
              </CardContent>
            </Card>
            <Card variant="base" padding="lg">
              <CardHeader>
                <h2>Collection outcomes</h2>
              </CardHeader>
              <CardContent>
                {!comparison.coverage.length && (
                  <p>Collection outcomes match.</p>
                )}
                <ul className="divide-border-neutral-secondary divide-y">
                  {comparison.coverage
                    .slice(0, limit)
                    .map(({ id, before, after }) => (
                      <li
                        key={id}
                        className="flex flex-wrap justify-between gap-2 py-2 text-sm"
                      >
                        <p>
                          {(after ?? before)?.operation} ·{" "}
                          {(after ?? before)?.region}
                        </p>
                        <p>
                          {before?.status ?? "unavailable"} →{" "}
                          {after?.status ?? "unavailable"}
                        </p>
                      </li>
                    ))}
                </ul>
                {comparison.coverage.length > limit && (
                  <p className="mt-2 text-sm">
                    Showing {limit} of {comparison.coverage.length} collection
                    differences.
                  </p>
                )}
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </ContentLayout>
  );
}
