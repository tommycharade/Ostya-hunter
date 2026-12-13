import { Network } from "lucide-react";
import Link from "next/link";

import { readDesignRun } from "@/actions/architecture/design-runs";
import {
  getDesignHistory,
  getDesignRevision,
  getEditableDesign,
} from "@/actions/architecture/designs";
import { getScanArchitectureEvidence } from "@/actions/architecture/evidence";
import { listArchitectureProfiles } from "@/actions/architecture/profiles";
import { threatAvailability } from "@/actions/architecture/threat-reviews";
import { DesignChatForm } from "@/components/architecture/design-chat-form";
import { EditDesignForm } from "@/components/architecture/edit-design-form";
import { NativeArchitectCanvas } from "@/components/architecture/native-architect-canvas";
import { Button, Card, CardContent, CardHeader } from "@/components/shadcn";
import { ContentLayout } from "@/components/shadcn/content-layout";
import {
  canvasServiceLabels,
  nativeCanvasPayload,
} from "@/lib/architecture/native-canvas";
import {
  evidenceSourceLabels,
  evidenceView,
  resourceLabel,
} from "@/lib/architecture/workloads";
import { LIGHTHOUSE_ROUTE } from "@/lib/lighthouse-routes";

export default async function EditableArchitecturePage({
  params,
  searchParams,
}: {
  params: Promise<{ designId: string }>;
  searchParams: Promise<{ revision?: string; run?: string }>;
}) {
  const [{ designId }, query] = await Promise.all([params, searchParams]);
  const [design, history] = await Promise.all([
    getEditableDesign(designId),
    getDesignHistory(designId),
  ]);
  const current = design?.attributes.current_revision;
  const selected =
    query.revision && current?.id !== query.revision
      ? await getDesignRevision(designId, query.revision)
      : current;
  if (!design || !selected || !current) {
    return (
      <ContentLayout title="Editable design" icon={<Network />}>
        <Card variant="base" padding="lg">
          <CardHeader>
            <h2>Design unavailable</h2>
          </CardHeader>
          <CardContent>
            <Link className="underline" href="/scans">
              Back to scans
            </Link>
          </CardContent>
        </Card>
      </ContentLayout>
    );
  }

  const source = design.attributes;
  const { name, goal, graph, messages } = selected.payload;
  const [profiles, run, snapshot, threat] = await Promise.all([
    listArchitectureProfiles(graph.cloud),
    typeof query.run === "string" ? readDesignRun(design.id, query.run) : null,
    getScanArchitectureEvidence(
      source.source_scan_id,
      source.source_snapshot_id,
    ).catch(() => null),
    graph.cloud === "aws" ? threatAvailability() : null,
  ]);
  const nodes = graph.resources.map(({ source }) => source);
  const view = evidenceView({
    label: name,
    resources: nodes,
    relationships: graph.relationships.map(({ source }) => source),
  });
  const pinnedEvidence =
    snapshot?.digest === source.source_digest ? snapshot.evidence : undefined;
  const sourceLabels = pinnedEvidence
    ? evidenceSourceLabels(pinnedEvidence, view)
    : {};
  const readOnly = selected.id !== current.id;
  const canvas = nativeCanvasPayload(
    design.id,
    selected,
    readOnly,
    {
      scanId: source.source_scan_id,
      snapshotId: source.source_snapshot_id,
      sourceDigest: source.source_digest,
    },
    sourceLabels,
    pinnedEvidence?.resources,
  );
  return (
    <ContentLayout title="Editable design" icon={<Network />}>
      <div className="flex min-w-0 flex-col gap-4">
        <Card variant="base" padding="lg">
          <CardHeader>
            <h2 className="break-words">{name}</h2>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="max-w-prose break-words">{goal}</p>
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span>Revision {selected.number}</span>
              <Link
                className="underline"
                href={`/scans/${source.source_scan_id}/architecture?version=${source.source_snapshot_id}`}
              >
                Open source evidence
              </Link>
              {threat?.available && (
                <Button variant="outline" size="sm" asChild>
                  <Link
                    href={`${LIGHTHOUSE_ROUTE.AGENTS}?design=${design.id}&revision=${selected.id}`}
                  >
                    Review threats
                  </Link>
                </Button>
              )}
              {readOnly && (
                <Link
                  className="underline"
                  href={`/workloads/designs/${design.id}`}
                >
                  Open current revision
                </Link>
              )}
            </div>
            {canvas ? (
              <NativeArchitectCanvas
                key={selected.id}
                payload={canvas}
                serviceLabels={canvasServiceLabels(graph)}
              />
            ) : (
              <p className="text-sm" role="status">
                This revision is outside the canvas’s size or connection limits.
                Use Design details and Open source evidence to inspect the saved
                data.
              </p>
            )}
          </CardContent>
        </Card>
        <div className="grid min-w-0 gap-4 xl:grid-cols-2">
          <Card variant="base" padding="lg">
            <CardHeader>
              <h2>Design details</h2>
            </CardHeader>
            <CardContent className="space-y-4">
              {graph.resources.map((resource) => (
                <details
                  key={resource.id}
                  id={`design-component-${resource.id}`}
                  className="border-border-neutral-secondary rounded-md border px-3 py-2 text-sm"
                >
                  <summary className="cursor-pointer font-medium break-all">
                    {resourceLabel(resource.source)}
                  </summary>
                  <p className="mt-2 break-all">
                    {resource.state === "proposed"
                      ? "Proposed resource"
                      : "Baseline"}{" "}
                    · {resource.source.nativeId}
                  </p>
                  {Object.entries(resource.details).map(([key, detail]) => (
                    <p key={key} className="mt-1 break-words">
                      Proposed {key} · {detail.value}
                    </p>
                  ))}
                  {graph.confirmations
                    .filter((item) => item.resourceId === resource.id)
                    .map((item, index) => (
                      <div key={index} className="my-2 break-words">
                        <p>Confirmed behaviour · {item.behavior}</p>
                        <p className="text-text-neutral-secondary text-xs break-all">
                          {item.authorId} · {item.recordedAt}
                        </p>
                      </div>
                    ))}
                </details>
              ))}
              {view.relationships.length > 0 && (
                <details className="text-sm">
                  <summary className="cursor-pointer font-medium">
                    Connections · {view.relationships.length}
                  </summary>
                  <div className="mt-2 space-y-2">
                    {view.relationships.map(
                      ({ caption, primary, evidence: edge }, index) => (
                        <details
                          key={edge.id}
                          id={`design-connection-${edge.id}`}
                          className="border-border-neutral-secondary rounded-md border px-3 py-2"
                        >
                          <summary className="cursor-pointer break-words">
                            {caption}
                          </summary>
                          <p className="mt-2">
                            {graph.relationships[index].state === "proposed"
                              ? "Proposed relationship"
                              : primary
                                ? "Observed path"
                                : "Operational link"}
                          </p>
                          {typeof edge.settings?.priority === "number" && (
                            <p>Rule priority {edge.settings.priority}</p>
                          )}
                          {typeof edge.settings?.weight === "number" && (
                            <p>Target group weight {edge.settings.weight}</p>
                          )}
                          {edge.evidence.length > 0 && (
                            <ul
                              aria-label="Source evidence"
                              className="mt-1 list-disc pl-5 break-words"
                            >
                              {edge.evidence.map((id) => (
                                <li key={id}>
                                  {Object.hasOwn(sourceLabels, id)
                                    ? sourceLabels[id]
                                    : id}
                                </li>
                              ))}
                            </ul>
                          )}
                        </details>
                      ),
                    )}
                  </div>
                </details>
              )}
              {graph.questions.length > 0 && (
                <details className="text-sm">
                  <summary className="cursor-pointer">
                    Open source questions · {graph.questions.length}
                  </summary>
                  <ul className="mt-2 list-disc pl-5">
                    {graph.questions.slice(0, 30).map((question, index) => (
                      <li key={index}>{question.reason.replace(/-/g, " ")}</li>
                    ))}
                  </ul>
                </details>
              )}
            </CardContent>
          </Card>
          <Card variant="base" padding="lg">
            <CardHeader>
              <h2 id="design-revision-history" tabIndex={-1}>
                Revision history
              </h2>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <section aria-label="Architectural profile" className="space-y-2">
                <h3 className="font-medium">Architectural profile</h3>
                <p>
                  {selected.payload.profile.settings?.name ??
                    (selected.payload.profile.mode === "opt-out"
                      ? "Profile opted out"
                      : "No cloud default selected")}
                </p>
                {selected.payload.profile.settings && (
                  <p>
                    Version {selected.payload.profile.settings.version} ·{" "}
                    {selected.payload.profile.settings.region || "Any region"} ·{" "}
                    {selected.payload.profile.settings.compute}
                  </p>
                )}
                <ul className="space-y-2">
                  {selected.payload.profileReview?.findings.map(
                    (finding, index) => (
                      <li className="break-words" key={index}>
                        {finding.principle && (
                          <p className="font-medium">{finding.principle}</p>
                        )}
                        <p>{finding.detail}</p>
                        {finding.resourceId && (
                          <p className="text-text-neutral-secondary text-xs break-all">
                            {finding.resourceId}
                          </p>
                        )}
                      </li>
                    ),
                  )}
                </ul>
                <Link className="underline" href="/workloads/profiles">
                  Manage architectural profiles
                </Link>
              </section>
              <div className="flex flex-wrap gap-3">
                {history.map(({ id, attributes }) => (
                  <Link
                    className="underline"
                    aria-current={id === selected.id ? "page" : undefined}
                    key={id}
                    href={`?revision=${id}`}
                  >
                    Revision {attributes.number}
                  </Link>
                ))}
              </div>
              <ul className="space-y-2">
                {messages.map((message, index) => (
                  <li key={index} className="break-words">
                    {message.text}
                  </li>
                ))}
              </ul>
              {!readOnly && (
                <>
                  <DesignChatForm
                    key={`${current.id}/${run?.id ?? ""}`}
                    design={design.id}
                    revision={current.id}
                    profiles={profiles}
                    initialRun={run}
                    profileChoice={current.payload.profileChoice ?? "default"}
                  />
                  <details className="border-border-neutral-secondary rounded-md border px-3 py-2">
                    <summary className="cursor-pointer">
                      Edit details or confirm behaviour
                    </summary>
                    <div className="mt-3">
                      <EditDesignForm
                        key={current.id}
                        design={design.id}
                        revision={current}
                        profiles={profiles}
                      />
                    </div>
                  </details>
                </>
              )}
            </CardContent>
          </Card>
        </div>
        {readOnly && (
          <Button asChild variant="outline">
            <Link href={`/workloads/designs/${design.id}`}>
              Return to current revision
            </Link>
          </Button>
        )}
      </div>
    </ContentLayout>
  );
}
