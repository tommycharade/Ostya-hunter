import Link from "next/link";

import type { ArchitectureObservation } from "@/actions/architecture/observations";
import type { ArchitectureViewJob } from "@/actions/architecture/views";
import { Button, Card, CardContent, CardHeader } from "@/components/shadcn";
import { buildCanvasLayout } from "@/lib/architecture/canvas-layout";
import { buildConfigurationSequences } from "@/lib/architecture/configuration-sequences";
import {
  buildDeployedPresentation,
  deployedPageLimits,
} from "@/lib/architecture/deployed-planner";
import type { ArchitectureEvidenceV1 } from "@/lib/architecture/evidence";
import {
  compileSelection,
  evidenceView,
  resourceLabel,
  suggestScanWorkloads,
} from "@/lib/architecture/workloads";

import { ConfigurationSequenceList } from "./configuration-sequence-list";
import { CreateDesignForm } from "./create-design-form";
import { EvidenceCanvas } from "./evidence-canvas";
import { GenerationControls } from "./generation-controls";
import { ObservedSequences } from "./observed-sequences";

const selectorLimit = 48;
const scanTime = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

export function WorkloadView({
  snapshot,
  version,
  workload,
  resource,
  page = "1",
  job,
  observation,
}: {
  snapshot: ArchitectureEvidenceV1;
  version: string;
  workload?: string;
  resource?: string[];
  page?: string;
  job: ArchitectureViewJob | null;
  observation: ArchitectureObservation | null;
}) {
  const resources = new Map(snapshot.resources.map((node) => [node.id, node]));
  if (!resources.size) return null;
  const workloads = suggestScanWorkloads(snapshot);
  const explicit = resource && compileSelection(snapshot, resource);
  const choice = resource
    ? explicit && { ...explicit, id: "manual", label: "Selected resources" }
    : workload
      ? workloads.find((group) => group.id === workload)
      : workloads[0];
  const selectedIds = new Set(choice?.resources.map((node) => node.id));
  const resourceIds = choice
    ? choice.resources.map((node) => node.id).sort()
    : [];
  const relationshipIds = choice
    ? choice.relationships.map((edge) => edge.id).sort()
    : [];
  const currentJob =
    job?.snapshot === version &&
    JSON.stringify(job.selection.resourceIds) === JSON.stringify(resourceIds) &&
    JSON.stringify(job.selection.relationshipIds) ===
      JSON.stringify(relationshipIds)
      ? job
      : null;
  const currentSample =
    observation?.attributes.snapshot_id === version &&
    JSON.stringify(observation.attributes.selection.resourceIds) ===
      JSON.stringify(resourceIds)
      ? observation
      : null;
  const saved = currentJob?.result
    ? { id: currentJob.id, result: currentJob.result }
    : currentJob?.latestReady;
  let view = choice && evidenceView(choice);
  let usesSavedView = false;
  if (choice && saved) {
    try {
      view = buildDeployedPresentation(
        snapshot,
        resourceIds,
        relationshipIds,
      ).apply(saved.result.plan);
      usesSavedView = true;
    } catch {
      // The diagram remains available from the saved evidence when a plan cannot be replayed.
    }
  }
  const layout = view ? buildCanvasLayout(view, resources) : null;
  const reads = new Map(snapshot.coverage.map((read) => [read.id, read]));
  const relevant = new Set([
    ...(view?.resources.flatMap((resource) => resource.evidence) ?? []),
    ...(view?.relationships.flatMap(({ evidence }) => evidence.evidence) ?? []),
  ]);
  const sourceLabels = Object.fromEntries(
    snapshot.evidence.flatMap(({ id, readId }) => {
      const read = reads.get(readId);
      return relevant.has(id) && read
        ? [[id, `${read.operation} · ${read.region} · ${read.source}`]]
        : [];
    }),
  );
  const pages = Math.ceil(resources.size / selectorLimit);
  const currentPage = /^\d{1,3}$/.test(page)
    ? Math.min(pages, Math.max(1, Number(page)))
    : 1;
  const manualCandidates = snapshot.resources.slice(
    (currentPage - 1) * selectorLimit,
    currentPage * selectorLimit,
  );
  const sharedParams = new URLSearchParams({ version });
  if (workload && !resource) sharedParams.set("workload", workload);
  if (resource?.length && explicit) {
    for (const id of resource) sharedParams.append("resource", id);
  }
  const pageUrl = (index: number) => {
    const query = new URLSearchParams(sharedParams);
    query.set("selectionPage", String(index));
    return `?${query.toString()}#select-resources`;
  };

  return (
    <Card variant="base" padding="lg">
      <CardHeader>
        <h2>Configuration diagram</h2>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-4">
        <p className="text-text-neutral-secondary text-sm">
          {snapshot.source.cloud === "azure" ? "Subscription" : "Account"}{" "}
          <span translate="no">{snapshot.source.accountId}</span> ·{" "}
          <time dateTime={snapshot.window.startedAt}>
            {scanTime.format(new Date(snapshot.window.startedAt))} UTC
          </time>
        </p>
        {workloads.length > 0 && (
          <form className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="version" value={version} />
            <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
              Workload
              <select
                name="workload"
                defaultValue={choice?.id === "manual" ? "" : choice?.id}
                className="border-border-neutral-secondary bg-bg-neutral-primary text-text-neutral-primary focus-visible:ring-button-primary min-w-0 rounded-md border px-2 py-2 focus-visible:ring-2"
              >
                {choice?.id === "manual" && (
                  <option value="" disabled>
                    Selected resources
                  </option>
                )}
                {workloads.map((workload) => (
                  <option key={workload.id} value={workload.id}>
                    {workload.label}
                  </option>
                ))}
              </select>
            </label>
            <Button type="submit" variant="outline">
              View workload
            </Button>
          </form>
        )}
        <details
          open={currentPage > 1 || undefined}
          id="select-resources"
          className="border-border-neutral-secondary rounded-md border px-3 py-2"
        >
          <summary className="cursor-pointer text-sm font-medium">
            Select resources
          </summary>
          <form className="mt-3 flex flex-col items-start gap-3">
            <input type="hidden" name="version" value={version} />
            <fieldset className="w-full">
              <legend className="mb-2 text-sm">
                Choose up to {deployedPageLimits.resources} saved resources
              </legend>
              <div className="border-border-neutral-secondary grid max-h-56 gap-1 overflow-y-auto rounded-md border p-2 sm:grid-cols-2">
                {manualCandidates.map((node) => (
                  <label
                    key={node.id}
                    className="flex min-w-0 items-start gap-2 p-1 text-sm"
                  >
                    <input
                      type="checkbox"
                      name="resource"
                      value={node.id}
                      defaultChecked={selectedIds.has(node.id)}
                      className="mt-1"
                    />
                    <span className="break-all">
                      {resourceLabel(node)} · {node.region}
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            {pages > 1 && (
              <nav
                aria-label="Resource selection pages"
                className="flex flex-wrap items-center gap-3 text-sm"
              >
                {currentPage > 1 && (
                  <Link href={pageUrl(currentPage - 1)} className="underline">
                    Previous
                  </Link>
                )}
                <span>
                  Page {currentPage} of {pages}
                </span>
                {currentPage < pages && (
                  <Link href={pageUrl(currentPage + 1)} className="underline">
                    Next
                  </Link>
                )}
              </nav>
            )}
            <Button type="submit" variant="outline">
              Draw selection
            </Button>
          </form>
        </details>
        {view && layout ? (
          <>
            <GenerationControls
              key={`${version}/${choice?.id}/${currentJob?.id ?? ""}`}
              initialJob={currentJob}
              scan={snapshot.source.scanId}
              snapshot={version}
              resourceIds={resourceIds}
              relationshipIds={relationshipIds}
            />
            <CreateDesignForm
              scan={snapshot.source.scanId}
              snapshot={version}
              sourceView={usesSavedView ? saved?.id : undefined}
              resources={resourceIds}
              relationships={relationshipIds}
              initialName={view.title}
            />
            {choice?.partial && (
              <p className="text-text-neutral-secondary text-sm">
                This view shows part of the workload. Choose a smaller set of
                resources to inspect other routes.
              </p>
            )}
            <EvidenceCanvas
              key={`${version}/${choice?.id}/${choice?.resources.map((node) => node.id).join("/")}`}
              layout={layout}
              title={view.title}
              scan={snapshot.source.scanId}
              version={usesSavedView && saved ? saved.id : version}
              account={snapshot.source.accountId}
              sourceLabels={sourceLabels}
              assessments={
                snapshot.assessments?.filter((assessment) =>
                  selectedIds.has(assessment.resourceId),
                ) ?? []
              }
              assessmentCoverage={snapshot.assessmentCoverage}
            />
            <ConfigurationSequenceList
              sequences={buildConfigurationSequences(view)}
              resources={resources}
              sourceLabels={sourceLabels}
            />
            {snapshot.source.cloud === "aws" && (
              <ObservedSequences
                key={`${version}/${resourceIds.join("/")}`}
                scan={snapshot.source.scanId}
                snapshot={version}
                labels={Object.fromEntries(
                  view.resources.map((node) => [node.id, resourceLabel(node)]),
                )}
                regions={Array.from(
                  new Set(
                    view.resources
                      .map((node) => node.region)
                      .filter((region) => region !== "global"),
                  ),
                ).sort()}
                initial={currentSample}
              />
            )}
          </>
        ) : (
          <p role="status" className="text-text-neutral-secondary text-sm">
            Choose a suggested workload or select up to{" "}
            {deployedPageLimits.resources} resources from this snapshot.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
