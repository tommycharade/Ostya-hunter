"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";

import { getDesignHistory } from "@/actions/architecture/designs";
import {
  listThreatReviews,
  readThreatReview,
  startThreatReview,
} from "@/actions/architecture/threat-reviews";
import { Button } from "@/components/shadcn/button/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/shadcn/sheet/sheet";
import { useArchitectureJobPolling } from "@/hooks/use-architecture-job-polling";
import {
  AGENT_DRAWER,
  navigateAgentDrawer,
} from "@/lib/architecture/agent-drawer";
import {
  reviewId,
  threatJobPending,
  threatStateLabel,
  type ThreatJob,
} from "@/lib/architecture/threat-review";

export interface ThreatReviewContext {
  designs: { id: string; name: string }[];
  design: string;
  revision: string;
  revisions: { id: string; number: number }[];
  reviews: ThreatJob[];
  job: ThreatJob | null;
}

const gapLabels: Record<string, string> = {
  "unsupported-model-references":
    "Some model observations were excluded because their sources could not be verified.",
  "authentication-unverified": "Authentication coverage is incomplete.",
  "classification-unverified": "Data classification needs confirmation.",
  "reachability-unverified":
    "Observed relationships do not establish network reachability.",
  "design-questions-open": "The saved design has open evidence questions.",
  "snapshot-unavailable": "The Prowler snapshot was unavailable.",
  "snapshot-stale": "The Prowler snapshot is older than seven days.",
  "scan-coverage-partial": "Some Prowler reads were denied or incomplete.",
  "scan-findings-truncated": "The review received a limited finding set.",
  "finding-mapping-incomplete": "Some Prowler findings could not be mapped.",
};

function designHref(job: ThreatJob) {
  return `/workloads/designs/${job.attributes.design_id}?revision=${job.attributes.revision_id}`;
}

function ReferenceLink({
  job,
  kind,
  id,
}: {
  job: ThreatJob;
  kind: "component" | "flow" | "finding";
  id: string;
}) {
  if (kind === "finding" && reviewId.safeParse(id).success) {
    return (
      <Link className="underline" href={`/findings/${id}`}>
        Prowler finding
      </Link>
    );
  }
  const link = kind === "flow" ? "connection" : "component";
  return (
    <Link
      className="underline"
      href={`${designHref(job)}#design-${link}-${encodeURIComponent(id)}`}
    >
      Design {link}
    </Link>
  );
}

function ReviewResult({ job }: { job: ThreatJob }) {
  const { attributes } = job;
  const result = attributes.result;
  return (
    <section
      className="min-w-0 space-y-3"
      aria-labelledby="active-review-status"
    >
      <h3 id="active-review-status" className="font-semibold" role="status">
        {threatStateLabel[attributes.state]}
      </h3>
      <div className="flex flex-wrap gap-3 text-sm">
        <Link className="underline" href={designHref(job)}>
          Open assessed revision
        </Link>
        {attributes.snapshot_id && (
          <Link
            className="underline"
            href={`/scans/${attributes.source_scan_id}/architecture?version=${attributes.snapshot_id}`}
          >
            Open Prowler evidence
          </Link>
        )}
        {attributes.has_report && (
          <a
            className="underline"
            href={`/api/agents/jobs/${job.id}/artifact`}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open report JSON
          </a>
        )}
      </div>
      {attributes.evidence_time && (
        <p className="text-text-neutral-secondary text-sm">
          Evidence collected{" "}
          {new Intl.DateTimeFormat("en-GB", {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone: "Europe/London",
          }).format(new Date(attributes.evidence_time))}
        </p>
      )}
      {attributes.state === "needs_input" && (
        <p className="text-sm">
          Choose an AWS revision with a smaller set of active components.
        </p>
      )}
      {attributes.failure_code && attributes.state !== "needs_input" && (
        <p className="text-sm">
          The review did not publish a result. You can start a new review or
          share this job ID with support.
        </p>
      )}
      {attributes.termination_status === "failed" && (
        <p className="text-sm">
          Worker cleanup could not be confirmed by the deadline.
        </p>
      )}
      {result && (
        <div className="space-y-4 text-sm">
          <p className="break-words">{result.summary}</p>
          {result.gaps.length > 0 && (
            <details>
              <summary className="cursor-pointer font-medium">
                Coverage gaps
              </summary>
              <ul className="list-disc space-y-1 pt-2 pl-5">
                {result.gaps.map((gap) => (
                  <li key={gap}>
                    {gapLabels[gap] ?? "Additional evidence needs review."}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {result.comparison && (
            <p>
              {result.comparison.new.length} new ·{" "}
              {result.comparison.changed.length} changed ·{" "}
              {result.comparison.noLongerObserved.length} no longer observed
              {result.comparison.coverageChanged
                ? " · Evidence coverage changed"
                : ""}
            </p>
          )}
          <ul className="space-y-3">
            {result.threats.map((threat) => (
              <li
                key={threat.fingerprint}
                className="border-border-neutral-secondary space-y-2 rounded-md border p-3 break-words"
              >
                <p className="text-text-neutral-secondary text-xs capitalize">
                  {threat.category.replace(/-/g, " ")} · {threat.severity}{" "}
                  severity · {threat.confidence} confidence
                </p>
                <h4 className="font-semibold">{threat.title}</h4>
                <p>{threat.scenario}</p>
                <p>
                  <span className="font-medium">Suggested control</span>{" "}
                  {threat.mitigation}
                </p>
                <div className="flex flex-wrap gap-3 text-xs">
                  <ReferenceLink job={job} {...threat.target} />
                  {threat.evidence
                    .filter(
                      ({ id, kind }) =>
                        id !== threat.target.id || kind !== threat.target.kind,
                    )
                    .map((ref) => (
                      <ReferenceLink
                        key={ref.kind + ref.id}
                        job={job}
                        {...ref}
                      />
                    ))}
                </div>
              </li>
            ))}
          </ul>
          {result.questions.length > 0 && (
            <section
              className="space-y-2"
              aria-label="Questions for the reviewer"
            >
              <h4 className="font-semibold">Questions for the reviewer</h4>
              <ul className="list-disc space-y-2 pl-5">
                {result.questions.map(({ target, question }, index) => (
                  <li key={target.id + index} className="break-words">
                    {question} <ReferenceLink job={job} {...target} />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </section>
  );
}

export function ThreatReviewDrawer({
  context,
  open,
  onOpenChange,
  canStart,
}: {
  context: ThreatReviewContext;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canStart: boolean;
}) {
  const [design, setDesign] = useState(context.design);
  const [revision, setRevision] = useState(context.revision);
  const [revisions, setRevisions] = useState(context.revisions);
  const [reviews, setReviews] = useState(context.reviews);
  const [baseline, setBaseline] = useState("none");
  const [job, setJob] = useState(context.job);
  const [error, setError] = useState("");
  const [busy, transition] = useTransition();
  const submission = useRef<{ hash: string; key: string } | null>(null);
  const pending = job ? threatJobPending(job) : false;

  function updateJob(next: ThreatJob) {
    setJob(next);
    setReviews((rows) => [next, ...rows.filter(({ id }) => id !== next.id)]);
  }

  useArchitectureJobPolling(
    design,
    open && pending ? job?.id : undefined,
    2800,
    async (_scope, id, elapsed, active) => {
      const result = await readThreatReview(id);
      if (!active()) return false;
      if (!result) {
        setError(
          "Status could not be refreshed. Reopen the review from history.",
        );
        return elapsed < 30_000;
      }
      setError("");
      updateJob(result);
      return threatJobPending(result);
    },
  );

  function selectDesign(id: string) {
    setDesign(id);
    setRevision("");
    setBaseline("none");
    setError("");
    transition(async () => {
      const [saved, history] = await Promise.all([
        getDesignHistory(id),
        listThreatReviews(id),
      ]);
      setRevisions(
        saved.map((row) => ({ id: row.id, number: row.attributes.number })),
      );
      setRevision(saved[0]?.id ?? "");
      setReviews(history);
    });
  }

  function startReview() {
    const hash = [design, revision, baseline].join(":");
    if (submission.current?.hash !== hash) {
      submission.current = { hash, key: crypto.randomUUID() };
    }
    const key = submission.current.key;
    const submissionUrl = window.location.href;
    setError("");
    transition(async () => {
      const response = await startThreatReview({
        design,
        revision,
        key,
        ...(baseline !== "none" ? { baseline } : {}),
      });
      if (response.job) {
        submission.current = null;
        updateJob(response.job);
        if (window.location.href === submissionUrl) {
          navigateAgentDrawer(AGENT_DRAWER.THREAT_REVIEW, response.job.id);
        }
      } else {
        setError(response.error);
      }
    });
  }

  function cancelReview() {
    if (!job) return;
    transition(async () => {
      const next = await readThreatReview(job.id, true);
      if (next) updateJob(next);
      else
        setError(
          "Cancellation could not be confirmed. Check the review status.",
        );
    });
  }

  const comparable = reviews.filter(
    ({ attributes }) => attributes.result !== null,
  );
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full overflow-y-auto sm:max-w-2xl"
      >
        <SheetHeader>
          <SheetTitle>Threat Modeller</SheetTitle>
          <SheetDescription>
            Review a saved AWS design and its Prowler evidence.
          </SheetDescription>
        </SheetHeader>
        <div className="min-w-0 space-y-5 p-4 pt-0">
          {canStart && (
            <div className="space-y-3">
              <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                <Select
                  value={design}
                  onValueChange={selectDesign}
                  disabled={busy || pending}
                >
                  <SelectTrigger aria-label="AWS design">
                    <SelectValue placeholder="Choose a design" />
                  </SelectTrigger>
                  <SelectContent>
                    {context.designs.map(({ id, name }) => (
                      <SelectItem value={id} key={id}>
                        {name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select
                  value={revision}
                  onValueChange={setRevision}
                  disabled={!design || busy || pending}
                >
                  <SelectTrigger aria-label="Saved revision">
                    <SelectValue placeholder="Choose a revision" />
                  </SelectTrigger>
                  <SelectContent>
                    {revisions.map(({ id, number }) => (
                      <SelectItem value={id} key={id}>
                        Revision {number}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {comparable.length > 0 && (
                <Select
                  value={baseline}
                  onValueChange={setBaseline}
                  disabled={busy || pending}
                >
                  <SelectTrigger aria-label="Compare with a previous review">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">
                      Review without a comparison
                    </SelectItem>
                    {comparable.map((row) => (
                      <SelectItem value={row.id} key={row.id}>
                        Review from{" "}
                        {new Date(row.attributes.inserted_at).toLocaleString(
                          "en-GB",
                        )}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {context.designs.length === 0 ? (
                <Link className="text-sm underline" href="/workloads/designs">
                  Open saved designs
                </Link>
              ) : (
                <Button
                  type="button"
                  onClick={startReview}
                  disabled={!revision || busy || pending}
                >
                  {busy && !pending ? "Working…" : "Run threat review"}
                </Button>
              )}
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm">
              {error}
            </p>
          )}
          {job && <ReviewResult job={job} />}
          {pending && job?.attributes.state !== "cancel_requested" && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={cancelReview}
            >
              Cancel review
            </Button>
          )}
          {reviews.length > 0 && (
            <section className="space-y-2" aria-label="Review history">
              <h3 className="text-sm font-semibold">Review history</h3>
              <ul className="space-y-1">
                {reviews.map((row) => (
                  <li key={row.id}>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={row.id === job?.id}
                      onClick={() => {
                        updateJob(row);
                        navigateAgentDrawer(AGENT_DRAWER.THREAT_REVIEW, row.id);
                      }}
                    >
                      {threatStateLabel[row.attributes.state]} ·{" "}
                      {new Date(row.attributes.inserted_at).toLocaleDateString(
                        "en-GB",
                      )}
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
