"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";

import {
  readRemediationJob,
  submitRemediation,
} from "@/actions/architecture/remediation";
import { Badge } from "@/components/shadcn/badge/badge";
import { Button } from "@/components/shadcn/button/button";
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
  type RemediationInput,
  type RemediationJob,
  remediationPending,
  remediationSourceMessage,
  remediationStateLabel,
} from "@/lib/architecture/remediation";
import { LIGHTHOUSE_ROUTE } from "@/lib/lighthouse-routes";

function downloadPatch(patch: string) {
  const url = URL.createObjectURL(
    new Blob([patch], { type: "text/x-diff;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "remediation.patch";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface RemediationDrawerProps {
  input: RemediationInput | null;
  sourceIssue?: string;
  initialJob: RemediationJob | null;
  history: RemediationJob[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  enabled: boolean;
}

export function RemediationDrawer({
  input,
  sourceIssue,
  initialJob,
  history,
  open,
  onOpenChange,
  enabled,
}: RemediationDrawerProps) {
  const [job, setJob] = useState(initialJob ?? history[0] ?? null);
  const [rows, setRows] = useState(history);
  const [error, setError] = useState("");
  const [working, transition] = useTransition();
  const key = useRef<string | null>(null);
  const pending = job ? remediationPending(job) : false;
  const proposal = job?.attributes.result;
  const status = job?.attributes.state;
  const phase = job?.attributes.phase;
  const source = input?.attributes;

  function updateJob(next: RemediationJob) {
    setJob(next);
    setRows((previous) => [
      next,
      ...previous.filter((row) => row.id !== next.id),
    ]);
  }

  useArchitectureJobPolling(
    source?.design_id ?? "",
    open && pending ? job?.id : undefined,
    3500,
    async (_design, id, elapsed, active) => {
      const next = await readRemediationJob(id);
      if (!active()) return false;
      if (next) {
        setError("");
        updateJob(next);
        return remediationPending(next);
      }
      setError(
        "Could not refresh the proposal. Reopen it from proposal history.",
      );
      return elapsed < 30_000;
    },
  );

  function start() {
    if (!input || !source || !source.can_start || !enabled || pending) return;
    const requestKey = key.current ?? crypto.randomUUID();
    key.current = requestKey;
    const submissionUrl = window.location.href;
    setError("");
    transition(async () => {
      const response = await submitRemediation({
        design: source.design_id,
        revision: source.revision_id,
        finding: input.id,
        key: requestKey,
      });
      if ("job" in response && response.job) {
        key.current = null;
        updateJob(response.job);
        if (window.location.href === submissionUrl) {
          navigateAgentDrawer(AGENT_DRAWER.REMEDIATION, response.job.id);
        }
      } else if ("error" in response) {
        setError(response.error);
      }
    });
  }

  function cancel() {
    if (!job || !pending) return;
    setError("");
    transition(async () => {
      const next = await readRemediationJob(job.id, true);
      if (next) updateJob(next);
      else
        setError(
          "Cancellation could not be confirmed. Refresh the proposal status.",
        );
    });
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full overflow-y-auto sm:max-w-2xl"
      >
        <SheetHeader>
          <SheetTitle>Remediation Engineer</SheetTitle>
          <SheetDescription>
            Prepare and verify a CloudFormation patch from a saved finding.
          </SheetDescription>
        </SheetHeader>
        <div className="flex min-w-0 flex-col gap-5 p-4 pt-0">
          {source && input && (
            <section
              aria-label="Patch scope"
              className="flex min-w-0 flex-col gap-3"
            >
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-semibold">{source.design_name}</h3>
                <Badge variant="lighthouse">Patch only</Badge>
              </div>
              <p className="text-text-neutral-secondary text-sm">
                Revision {source.revision_number}
              </p>
              <p className="font-mono text-xs break-all">
                {source.repository}/{source.template_path}
              </p>
              <div className="flex flex-wrap gap-x-3 gap-y-2 text-sm">
                <Link className="underline" href={"/findings/" + input.id}>
                  Open Prowler finding
                </Link>
                <Link
                  className="underline"
                  href={LIGHTHOUSE_ROUTE.AGENTS + "?review=" + source.review_id}
                >
                  Open cited threat review
                </Link>
              </div>
              {source.can_start && (
                <Button
                  type="button"
                  className="self-start"
                  disabled={working || pending || !enabled}
                  onClick={start}
                >
                  Generate patch
                </Button>
              )}
            </section>
          )}
          {(error || sourceIssue) && (
            <p role="alert" className="text-sm">
              {error || sourceIssue}
            </p>
          )}
          {job && status && (
            <section
              aria-label="Proposal result"
              className="flex min-w-0 flex-col gap-3"
            >
              <p role="status" className="font-semibold">
                {status === "running" && phase
                  ? phase === "editor"
                    ? "Preparing patch on Fargate"
                    : "Verifying patch on Fargate"
                  : remediationStateLabel[status]}
              </p>
              {status === "needs_input" && (
                <p className="text-sm">
                  {remediationSourceMessage(job.attributes.failure_code) ??
                    "Review the source mapping and bucket access intent before retrying."}
                </p>
              )}
              {(status === "failed" || status === "timed_out") && (
                <p className="text-sm">
                  The task ended before it could publish a verified patch.
                </p>
              )}
              {pending &&
                source?.can_start &&
                status !== "cancel_requested" && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={working}
                    onClick={cancel}
                    className="self-start"
                  >
                    Cancel proposal
                  </Button>
                )}
              {status === "succeeded" && proposal && (
                <>
                  <p className="text-sm">{proposal.rationale}</p>
                  <div className="flex flex-wrap items-center gap-3">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => downloadPatch(proposal.patch)}
                    >
                      Download patch
                    </Button>
                    <a
                      className="text-sm underline"
                      href={"/api/agents/jobs/" + job.id + "/artifact"}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Open verification JSON
                    </a>
                  </div>
                  <pre
                    aria-label="CloudFormation patch"
                    tabIndex={0}
                    className="bg-bg-neutral-secondary max-h-72 overflow-auto rounded-md p-3 text-xs"
                  >
                    {proposal.patch}
                  </pre>
                  <p className="text-text-neutral-secondary text-sm">
                    Editor and independent validator completed on Fargate.
                  </p>
                  <p className="text-text-neutral-secondary text-sm">
                    After an approved deployment, rerun{" "}
                    <code className="break-all">
                      {proposal.verification_check}
                    </code>
                    .
                  </p>
                  <dl className="flex flex-col gap-1 text-xs">
                    <dt className="font-semibold">Base commit</dt>
                    <dd className="font-mono break-all">
                      {proposal.verification.base_commit}
                    </dd>
                    <dt className="font-semibold">Patch SHA-256</dt>
                    <dd className="font-mono break-all">
                      {proposal.verification.patch_sha256}
                    </dd>
                  </dl>
                </>
              )}
            </section>
          )}
          {rows.length > 1 && (
            <section
              aria-label="Proposal history"
              className="flex flex-col gap-2"
            >
              <h3 className="text-sm font-semibold">Proposal history</h3>
              {rows.map((row) => (
                <Link
                  className="text-sm underline"
                  key={row.id}
                  href={LIGHTHOUSE_ROUTE.AGENTS + "?proposal=" + row.id}
                >
                  {remediationStateLabel[row.attributes.state]} ·{" "}
                  {new Date(row.attributes.inserted_at).toLocaleString("en-GB")}
                </Link>
              ))}
            </section>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
