"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";

import {
  type ArchitectureViewJob,
  cancelArchitectureView,
  readArchitectureView,
  startArchitectureView,
} from "@/actions/architecture/views";
import { Button } from "@/components/shadcn";
import { useArchitectureJobPolling } from "@/hooks/use-architecture-job-polling";

const labels = {
  queued: "The Architect view is queued.",
  running: "The Architect is generating this view.",
  ready: "The Architect view is ready.",
  failed: "Generation failed. You can retry with this saved evidence.",
  cancelled: "Generation was cancelled.",
} as const;

export function GenerationControls({
  initialJob,
  scan,
  snapshot,
  resourceIds,
  relationshipIds,
}: {
  initialJob: ArchitectureViewJob | null;
  scan: string;
  snapshot: string;
  resourceIds: string[];
  relationshipIds: string[];
}) {
  const router = useRouter();
  const search = useSearchParams();
  const [job, setJob] = useState(initialJob);
  const [message, setMessage] = useState("");
  const [stalled, setStalled] = useState(false);
  const [working, transition] = useTransition();
  const polling = job?.state === "running" || job?.state === "queued";
  const jobId = job?.id;

  useArchitectureJobPolling(
    scan,
    polling && !stalled ? jobId : undefined,
    1800,
    async (scope, activeJob, elapsed, active) => {
      const next = await readArchitectureView(scope, activeJob);
      if (!active()) return false;
      if (!next) {
        setMessage("Could not refresh the saved job.");
      } else {
        setMessage("");
        setJob(next);
        if (next.state === "ready") {
          router.refresh();
          return false;
        }
        if (
          next.state === "running" &&
          Date.now() - new Date(next.updatedAt).valueOf() > 90_000
        ) {
          setStalled(true);
          return false;
        }
      }
      if (elapsed >= 100_000) {
        setStalled(true);
        return false;
      }
      return !next || next.state === "queued" || next.state === "running";
    },
  );

  function start(regenerate: boolean) {
    transition(async () => {
      const next = await startArchitectureView(
        scan,
        snapshot,
        resourceIds,
        relationshipIds,
        regenerate,
      );
      if (!next) {
        setMessage(
          "Could not start generation. Check your permissions or try again.",
        );
        return;
      }
      setMessage("");
      setStalled(false);
      setJob(next);
      const params = new URLSearchParams(search);
      params.set("version", snapshot);
      params.set("viewJob", next.id);
      router.replace(`?${params.toString()}`, { scroll: false });
    });
  }

  function cancel() {
    if (!jobId) return;
    transition(async () => {
      const next = await cancelArchitectureView(scan, jobId);
      if (next) {
        setMessage("");
        setJob(next);
      } else {
        setMessage("Could not cancel the saved job.");
      }
    });
  }

  return (
    <div className="border-border-neutral-secondary flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2">
      <p role="status" className="text-text-neutral-secondary text-sm">
        {message ||
          (stalled
            ? "Generation stopped responding. Retry with this saved evidence."
            : job
              ? labels[job.state]
              : "Generate an Architect view for this selection.")}
      </p>
      <div className="flex flex-wrap gap-2">
        {polling && (
          <Button
            type="button"
            variant="outline"
            disabled={working}
            onClick={cancel}
          >
            Cancel generation
          </Button>
        )}
        {(!polling || stalled) && (
          <Button
            type="button"
            disabled={working}
            onClick={() => start(Boolean(job))}
          >
            {job?.state === "ready"
              ? "Regenerate view"
              : job
                ? "Retry generation"
                : "Generate Architect view"}
          </Button>
        )}
      </div>
    </div>
  );
}
