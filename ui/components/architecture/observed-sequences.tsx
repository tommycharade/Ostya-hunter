"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";

import {
  type ArchitectureObservation,
  readObservation,
  startObservation,
} from "@/actions/architecture/observations";
import { Button } from "@/components/shadcn";
import { useArchitectureJobPolling } from "@/hooks/use-architecture-job-polling";

const messages = {
  observed: "Calls observed in the selected sample.",
  unresolved:
    "X-Ray returned traces with zero resolved calls between selected resources.",
  empty: "X-Ray returned no traces in the selected window.",
  denied: "The AWS connection lacks permission to read the trace sample.",
  unavailable:
    "The X-Ray sample is unavailable. Verify the connection or try again.",
  timeout: "The X-Ray collection reached its time limit.",
  "no-supported-anchor":
    "The workload needs a Lambda function in this Region to locate trace samples.",
} as const;

const tracingMessages = {
  active:
    "Active. Lambda is configured to send traces for sampled invocations.",
  "pass-through":
    "Pass-through. Lambda forwards trace context. Application instrumentation can still send traces.",
  unknown:
    "Unknown. The source scan has no saved tracing mode for this function.",
} as const;

export function ObservedSequences({
  scan,
  snapshot,
  labels,
  regions,
  initial,
}: {
  scan: string;
  snapshot: string;
  labels: Record<string, string>;
  regions: string[];
  initial: ArchitectureObservation | null;
}) {
  const router = useRouter();
  const search = useSearchParams();
  const [observation, setObservation] = useState(initial);
  const [notice, setNotice] = useState("");
  const [pending, transition] = useTransition();
  const status = observation?.attributes.state;
  const collecting = status === "queued" || status === "running";
  const id = observation?.id;

  useArchitectureJobPolling(
    scan,
    collecting ? id : undefined,
    2200,
    async (scope, activeId, elapsed, active) => {
      const next = await readObservation(scope, activeId);
      if (!active()) return false;
      if (next) setObservation(next);
      const state = next?.attributes.state;
      if (state && !["queued", "running"].includes(state)) {
        setNotice("");
        return false;
      }
      if (elapsed >= 100_000) {
        setNotice(
          "Collection is still pending. Reload this link to check the saved sample.",
        );
        return false;
      }
      return true;
    },
  );

  function sample(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    transition(async () => {
      const next = await startObservation(
        scan,
        snapshot,
        Object.keys(labels),
        String(data.get("region")),
        Number(data.get("minutes")),
      );
      if (!next) {
        setNotice(
          "Could not request a sample. Check scan permissions and try again.",
        );
        return;
      }
      setObservation(next);
      setNotice("");
      const query = new URLSearchParams(search);
      query.set("version", snapshot);
      query.set("observation", next.id);
      router.replace(`?${query.toString()}`, { scroll: false });
    });
  }

  const result = observation?.attributes.result;
  const anchor = result?.anchor;
  const matchedLabels = result?.matchedResources
    ?.map((resource) => labels[resource])
    .filter(Boolean);
  if (regions.length === 0) return null;
  return (
    <section
      aria-label="Observed runtime sequences"
      className="border-border-neutral-secondary flex flex-col gap-3 rounded-lg border p-3 text-sm"
    >
      <h3 className="font-semibold">Observed runtime sequences</h3>
      <form onSubmit={sample} className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1">
          Region
          <select
            name="region"
            className="border-border-neutral-secondary bg-bg-neutral-primary rounded border px-2 py-1"
          >
            {regions.map((region) => (
              <option key={region}>{region}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          Recent sample window
          <select
            name="minutes"
            defaultValue="15"
            className="border-border-neutral-secondary bg-bg-neutral-primary rounded border px-2 py-1"
          >
            {[15, 30, 60].map((minutes) => (
              <option key={minutes} value={minutes}>
                {minutes} minutes
              </option>
            ))}
          </select>
        </label>
        <Button
          type="submit"
          variant="outline"
          disabled={pending || collecting}
        >
          Sample AWS X-Ray
        </Button>
      </form>
      <p role="status" className="text-text-neutral-secondary">
        {notice ||
          (collecting
            ? "Collecting the saved X-Ray sample."
            : result
              ? messages[result.status]
              : "Use the provider’s optional X-Ray permissions to sample calls for this workload.")}
      </p>
      {anchor && (
        <p className="text-text-neutral-secondary break-words">
          Saved tracing mode for{" "}
          {labels[anchor.resourceId] ?? "the selected Lambda"}
          {" · "}
          {tracingMessages[anchor.tracingMode]}
        </p>
      )}
      {observation && result?.samples !== undefined && (
        <p className="text-text-neutral-secondary break-words">
          {observation.attributes.region} ·{" "}
          <time dateTime={observation.attributes.window_start}>
            {observation.attributes.window_start}
          </time>{" "}
          to{" "}
          <time dateTime={observation.attributes.window_end}>
            {observation.attributes.window_end}
          </time>{" "}
          · {result.samples} sampled · {result.unresolved} unresolved spans
          {result.partial && " · Partial collection"}
        </p>
      )}
      {matchedLabels && matchedLabels.length > 0 && (
        <p className="text-text-neutral-secondary break-words">
          Matched resources · {matchedLabels.join(", ")}
        </p>
      )}
      {result?.sequences?.map((sequence) => (
        <ol key={sequence[0]?.id} className="list-decimal space-y-2 pl-6">
          {sequence.map((step) => (
            <li key={step.id} className="break-words">
              <span className="font-medium">
                {labels[step.from]} → {labels[step.to]}
              </span>{" "}
              · {step.action}
              <p className="text-text-neutral-secondary">
                <time dateTime={step.at}>{step.at}</time> · {step.durationMs} ms
                · X-Ray BatchGetTraces
              </p>
            </li>
          ))}
        </ol>
      ))}
    </section>
  );
}
