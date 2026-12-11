"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";

import {
  cancelDesignRun,
  type DesignRun,
  startDesignRun,
} from "@/actions/architecture/design-runs";
import type { ArchitectureProfile } from "@/actions/architecture/profiles";
import { Button } from "@/components/shadcn";
import { useDesignRunEvents } from "@/hooks/use-design-run-events";

export function DesignChatForm({
  design,
  revision,
  initialRun,
  profiles,
  profileChoice,
}: {
  design: string;
  revision: string;
  initialRun: DesignRun | null;
  profiles: ArchitectureProfile[];
  profileChoice: string;
}) {
  const router = useRouter();
  const [run, setRun] = useState(initialRun);
  const [text, setText] = useState("");
  const [pending, transition] = useTransition();
  const state = run?.attributes.state;
  const busy = state === "queued" || state === "running";
  const runId = run?.id;
  const awaitingRevision =
    state === "ready" && run?.attributes.base_revision_id === revision;

  useDesignRunEvents(
    design,
    busy || awaitingRevision ? runId : undefined,
    (next) => {
      if (!runId || !run) return;
      setText(
        next.reason === "revision-conflict"
          ? "Another edit was saved. Review that revision before starting again."
          : next.reason === "model-unavailable"
            ? "The approved Architect route is unavailable. You can try again."
            : next.reason === "profile-conflict"
              ? "The proposed design conflicts with the selected profile. Refine the request or explicitly select a different profile."
              : next.text,
      );
      setRun({
        id: runId,
        attributes: {
          state: next.state,
          failure_code: next.reason,
          base_revision_id: run.attributes.base_revision_id,
          result_revision_id: next.revision,
        },
      });
      if (next.state === "ready" && next.revision) {
        router.replace(`?revision=${next.revision}&run=${runId}`, {
          scroll: false,
        });
      }
    },
    () => setText("Reconnecting to the saved design request."),
  );

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    transition(async () => {
      const next = await startDesignRun(
        design,
        revision,
        String(data.get("message") ?? ""),
        String(data.get("profile") ?? "default"),
      );
      if (!next) {
        setText(
          "Could not start this request. Check the current revision and try again.",
        );
        return;
      }
      setRun(next);
      setText("The design request is queued.");
      form.reset();
      router.replace(`?run=${next.id}`, { scroll: false });
    });
  }

  function cancel() {
    if (!runId) return;
    transition(async () => {
      const next = await cancelDesignRun(design, runId);
      if (next) setRun(next);
      setText(
        next?.attributes.state === "cancelled"
          ? "The design request was cancelled."
          : "Could not cancel this request.",
      );
    });
  }

  return (
    <form className="flex flex-col gap-3 text-sm" onSubmit={submit}>
      <label className="flex flex-col gap-1">
        Architect request
        <textarea
          id="design-architect-request"
          name="message"
          required
          rows={3}
          maxLength={2000}
          className="border-border-neutral-secondary bg-bg-neutral-primary rounded-md border px-2 py-2"
        />
      </label>
      <label className="flex flex-col gap-1">
        Apply profile
        <select
          name="profile"
          defaultValue={profileChoice}
          className="border-border-neutral-secondary bg-bg-neutral-primary rounded-md border px-2 py-2"
        >
          <option value="default">Use the cloud default</option>
          <option value="none">Opt out</option>
          {profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.attributes.name}
            </option>
          ))}
        </select>
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending || busy}>
          Ask Architect
        </Button>
        {busy && (
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={cancel}
          >
            Cancel request
          </Button>
        )}
        <p role="status" className="text-text-neutral-secondary">
          {text}
        </p>
      </div>
    </form>
  );
}
