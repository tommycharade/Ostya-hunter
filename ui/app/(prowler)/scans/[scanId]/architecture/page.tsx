import { ArrowDownRight, Network } from "lucide-react";
import Link from "next/link";

import { getScanArchitectureEvidence } from "@/actions/architecture/evidence";
import { readObservation } from "@/actions/architecture/observations";
import { readArchitectureView } from "@/actions/architecture/views";
import { RelationshipDetails } from "@/components/architecture/relationship-details";
import { WorkloadView } from "@/components/architecture/workload-view";
import { Button, Card, CardContent, CardHeader } from "@/components/shadcn";
import { ContentLayout } from "@/components/shadcn/content-layout";

const stateLabels = {
  collected: "Collected",
  empty: "No resources",
  denied: "Access denied",
  failed: "Read failed",
  skipped: "Skipped",
  unsupported: "Unsupported",
} as const;

const previewLimit = 100;

const gapLabels = {
  "unresolved-target": "Target could not be resolved",
  "conflicting-evidence": "Collected sources disagree",
  "unsupported-configuration": "Configuration is outside current coverage",
  "dynamic-target": "The destination is determined at runtime",
  "coverage-limit": "Collection reached its limit",
  "upstream-unverified": "Publisher is unknown",
} as const;

export default async function ScanArchitecturePage({
  params,
  searchParams,
}: {
  params: Promise<{ scanId: string }>;
  searchParams: Promise<{
    version?: string | string[];
    workload?: string | string[];
    resource?: string | string[];
    selectionPage?: string | string[];
    viewJob?: string | string[];
    observation?: string | string[];
  }>;
}) {
  const [
    { scanId },
    { version, workload, resource, selectionPage, viewJob, observation },
  ] = await Promise.all([params, searchParams]);
  const result = Array.isArray(version)
    ? null
    : await getScanArchitectureEvidence(scanId, version);

  if (!result) {
    return (
      <ContentLayout title="Architecture evidence" icon={<Network />}>
        <Card variant="base" padding="lg">
          <CardHeader>Evidence unavailable</CardHeader>
          <CardContent>
            <p className="text-text-neutral-secondary mb-4">
              A connected AWS or Azure provider can collect evidence on its next
              scan.
            </p>
            <Button asChild variant="outline">
              <Link href="/scans">Back to scans</Link>
            </Button>
          </CardContent>
        </Card>
      </ContentLayout>
    );
  }

  const { evidence, id, digest } = result;
  const [job, runtimeSample] = await Promise.all([
    typeof viewJob === "string" ? readArchitectureView(scanId, viewJob) : null,
    typeof observation === "string"
      ? readObservation(scanId, observation)
      : null,
  ]);
  const resources = new Map(
    evidence.resources.map((resource) => [resource.id, resource]),
  );
  const reads = new Map(evidence.coverage.map((read) => [read.id, read]));
  const incomplete =
    evidence.gaps.length > 0 ||
    evidence.coverage.length === 0 ||
    evidence.coverage.some(
      (read) => read.status !== "collected" && read.status !== "empty",
    );

  return (
    <ContentLayout title="Architecture evidence" icon={<Network />}>
      <div className="flex min-w-0 flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-text-neutral-secondary max-w-prose">
            {incomplete ? "Partial evidence." : "Collected evidence."}{" "}
            {resources.size} resources and {evidence.relationships.length}{" "}
            relationships from this scan.
          </p>
          <Button asChild variant="outline">
            <Link href="/scans">Back to scans</Link>
          </Button>
        </div>
        <WorkloadView
          snapshot={evidence}
          version={id}
          workload={typeof workload === "string" ? workload : undefined}
          resource={typeof resource === "string" ? [resource] : resource}
          page={typeof selectionPage === "string" ? selectionPage : undefined}
          job={job}
          observation={runtimeSample}
        />
        <Card variant="base" padding="lg">
          <CardHeader>Recorded relationships</CardHeader>
          <CardContent>
            {evidence.relationships.length === 0 ? (
              <p className="text-text-neutral-secondary">
                No relationships were collected.
              </p>
            ) : (
              <ul className="border-border-neutral-secondary divide-border-neutral-secondary divide-y border-y">
                {evidence.relationships.slice(0, previewLimit).map((edge) => (
                  <li
                    key={edge.id}
                    className="flex items-start gap-3 py-3 text-sm"
                  >
                    <ArrowDownRight
                      aria-hidden="true"
                      className="text-button-primary mt-0.5 size-4 shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="font-medium break-all">
                        {resources.get(edge.source)?.nativeId}
                      </p>
                      <RelationshipDetails
                        edge={edge}
                        target={resources.get(edge.target)?.nativeId}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {evidence.relationships.length > previewLimit && (
              <p className="text-text-neutral-secondary mt-3 text-sm">
                Showing the first {previewLimit} relationships.
              </p>
            )}
          </CardContent>
        </Card>
        <div className="grid min-w-0 gap-5 lg:grid-cols-2">
          <Card variant="base" padding="lg">
            <CardHeader>Resources</CardHeader>
            <CardContent>
              {evidence.resources.length === 0 && (
                <p>No resources were collected.</p>
              )}
              <ul className="divide-border-neutral-secondary divide-y">
                {evidence.resources.slice(0, previewLimit).map((node) => (
                  <li key={node.id} className="py-2 text-sm">
                    <p className="font-medium break-all">{node.nativeId}</p>
                    <p className="text-text-neutral-secondary">{node.region}</p>
                  </li>
                ))}
              </ul>
              {evidence.resources.length > previewLimit && (
                <p>Showing the first {previewLimit} resources.</p>
              )}
            </CardContent>
          </Card>
          <Card variant="base" padding="lg">
            <CardHeader>Collection coverage</CardHeader>
            <CardContent>
              {evidence.coverage.length === 0 && (
                <p>No regional reads were available.</p>
              )}
              <dl className="divide-border-neutral-secondary divide-y">
                {evidence.coverage.map((read) => (
                  <div
                    key={read.id}
                    className="flex flex-wrap justify-between gap-2 py-2 text-sm"
                  >
                    <dt className="font-medium">
                      {read.operation} in {read.region}
                    </dt>
                    <dd className="text-text-neutral-secondary">
                      {stateLabels[read.status]}
                    </dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>
        </div>
        {evidence.gaps.length > 0 && (
          <Card variant="base" padding="lg">
            <CardHeader>Evidence gaps</CardHeader>
            <CardContent>
              <ul className="divide-border-neutral-secondary divide-y">
                {evidence.gaps.slice(0, previewLimit).map((gap, index) => (
                  <li key={`${gap.readId}-${index}`} className="py-2 text-sm">
                    <p className="font-medium">{gapLabels[gap.reason]}</p>
                    <p className="text-text-neutral-secondary break-all">
                      {(gap.source && resources.get(gap.source)?.nativeId) ??
                        reads.get(gap.readId)?.operation}
                      {gap.target ? ` → ${gap.target}` : ""}
                    </p>
                  </li>
                ))}
              </ul>
              {evidence.gaps.length > previewLimit && (
                <p className="text-text-neutral-secondary mt-3 text-sm">
                  Showing the first {previewLimit} of {evidence.gaps.length}{" "}
                  evidence gaps.
                </p>
              )}
            </CardContent>
          </Card>
        )}
        <details className="border-border-neutral-secondary rounded-lg border px-4 py-3">
          <summary className="cursor-pointer font-medium">
            Snapshot information
          </summary>
          <dl className="mt-4 grid min-w-0 gap-2 text-sm sm:grid-cols-[8rem_1fr]">
            <dt>Collection started</dt>
            <dd>
              <time dateTime={evidence.window.startedAt}>
                {evidence.window.startedAt}
              </time>
            </dd>
            <dt>Collection finished</dt>
            <dd>
              <time dateTime={evidence.window.endedAt}>
                {evidence.window.endedAt}
              </time>
            </dd>
            <dt>Version</dt>
            <dd>
              {version ? (
                id
              ) : (
                <Link
                  className="break-all underline"
                  href={`?version=${encodeURIComponent(id)}`}
                >
                  {id}
                </Link>
              )}
            </dd>
            <dt>SHA-256</dt>
            <dd className="break-all">{digest}</dd>
          </dl>
        </details>
      </div>
    </ContentLayout>
  );
}
