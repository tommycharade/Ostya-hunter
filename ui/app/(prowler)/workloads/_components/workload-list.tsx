import { ArrowUpRight, Boxes, ScanSearch } from "lucide-react";
import Link from "next/link";

import { deployedWorkloads } from "@/actions/architecture/workloads";
import { Button, Card, CardContent, CardHeader } from "@/components/shadcn";
import { diagramLink } from "@/lib/architecture/workload-map";
import { cn } from "@/lib/utils";

export async function WorkloadList({ page }: { page: number }) {
  const result = await deployedWorkloads(page);
  return (
    <Card variant="base" padding="lg">
      <CardHeader>
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Boxes aria-hidden="true" className="size-5" />
          Deployed workloads
        </h2>
        <p className="text-text-neutral-secondary text-sm">
          Applications identified from AWS tags, stacks and approved database
          connections.
        </p>
        {result && result.rows.length > 0 && (
          <p className="text-text-neutral-secondary text-xs">
            Across visible workloads · {result.summary.issues} confirmed{" "}
            {result.summary.issues === 1 ? "finding" : "findings"} ·{" "}
            {result.summary.possible} on suggested resources ·{" "}
            {result.summary.unassessed} with incomplete checks. Shared findings
            count once.
          </p>
        )}
      </CardHeader>
      <CardContent>
        {!result ? (
          <p role="status">
            Workloads are unavailable.{" "}
            <Link href="/workloads" className="text-button-primary underline">
              Try again
            </Link>
          </p>
        ) : result.rows.length === 0 ? (
          <div className="flex flex-wrap items-center gap-3 py-3">
            <ScanSearch aria-hidden="true" />
            <p className="text-text-neutral-secondary text-sm">
              {result.summary.pending
                ? "Waiting for the first AWS architecture scan. Check connected accounts and scan status."
                : "No workloads identified in available scans. Check application tags and collection coverage."}
            </p>
            <Button asChild variant="outline" size="sm">
              <Link href="/scans">View scans</Link>
            </Button>
          </div>
        ) : (
          <ul className="divide-border-neutral-secondary divide-y">
            {result.rows.map((app) => (
              <li
                key={app.id}
                className="grid min-w-0 gap-4 py-4 lg:grid-cols-[minmax(11rem,1fr)_2.2fr]"
              >
                <div>
                  <Link
                    prefetch={false}
                    className="inline-flex max-w-full items-center gap-1 text-base font-semibold break-all hover:underline"
                    href={diagramLink(app.id, app.environments[0].key)}
                  >
                    {app.name}
                    <ArrowUpRight
                      className="size-4 shrink-0"
                      aria-hidden="true"
                    />
                  </Link>
                  <p className="text-text-neutral-secondary mt-1 text-xs">
                    {app.environments.some((e) => e.partial)
                      ? "Partial view · Read only"
                      : app.environments.some((e) => e.confirmed)
                        ? "Identified"
                        : "Suggested"}{" "}
                    · {app.environments[0].reason}
                  </p>
                  {app.environments.length > 1 && (
                    <p className="text-text-neutral-secondary mt-1 text-xs">
                      {app.totals.issues} confirmed · {app.totals.possible} on
                      suggested resources across environments
                    </p>
                  )}
                </div>
                <div className="grid min-w-0 gap-2">
                  {app.environments.map((e) => (
                    <Link
                      key={e.key}
                      prefetch={false}
                      className="border-border-neutral-secondary hover:bg-bg-neutral-tertiary grid min-w-0 items-center gap-2 rounded-lg border px-3 py-2 text-sm sm:grid-cols-[1fr_auto]"
                      href={diagramLink(app.id, e.key)}
                    >
                      <span>
                        <strong className="break-all">{e.title}</strong>
                        <span className="text-text-neutral-secondary block text-xs">
                          {e.confirmed + e.suggested}{" "}
                          {e.confirmed + e.suggested === 1
                            ? "resource"
                            : "resources"}{" "}
                          · {e.suggested} suggested · {e.updated.slice(0, 10)}
                        </span>
                      </span>
                      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                        <span
                          className={cn(
                            e.issues > 0 &&
                              "text-text-error-primary font-semibold",
                          )}
                        >
                          {e.issues} confirmed{" "}
                          {e.issues === 1 ? "finding" : "findings"}
                        </span>
                        <span className="text-text-neutral-secondary">
                          {e.possible} on suggested resources
                        </span>
                        {(e.uncertain > 0 || e.unassessed > 0) && (
                          <span className="text-text-warning-primary">
                            Incomplete coverage
                          </span>
                        )}
                        {e.review > 0 && (
                          <span className="text-text-warning-primary">
                            {e.review} to review
                          </span>
                        )}
                      </span>
                    </Link>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
        {result && (page > 1 || result.more) && (
          <nav
            aria-label="Deployed workload pages"
            className="flex items-center gap-3 py-2 text-sm"
          >
            {page > 1 && (
              <Link href={"/workloads?deployed=" + (page - 1)}>Previous</Link>
            )}{" "}
            Page {page}{" "}
            {result.more && (
              <Link href={"/workloads?deployed=" + (page + 1)}>Next</Link>
            )}
          </nav>
        )}
      </CardContent>
    </Card>
  );
}
