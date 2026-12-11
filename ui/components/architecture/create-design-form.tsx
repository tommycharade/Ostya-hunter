"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";

import { createEditableDesign } from "@/actions/architecture/designs";
import { Button } from "@/components/shadcn";

export function CreateDesignForm({
  scan,
  snapshot,
  sourceView,
  resources,
  relationships,
  initialName,
}: {
  scan: string;
  snapshot: string;
  sourceView?: string;
  resources: string[];
  relationships: string[];
  initialName: string;
}) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [pending, transition] = useTransition();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    transition(async () => {
      setError("");
      const id = await createEditableDesign({
        scan,
        snapshot,
        sourceView,
        resources,
        relationships,
        name: String(fields.get("name") ?? ""),
        goal: String(fields.get("goal") ?? ""),
      });
      if (!id) {
        setError(
          "Could not create the design from this selection. Check your access and try again.",
        );
        return;
      }
      router.push(`/workloads/designs/${id}`);
    });
  }
  return (
    <details className="border-border-neutral-secondary rounded-md border px-3 py-2">
      <summary className="cursor-pointer text-sm font-medium">
        Create design from this scan
      </summary>
      <form
        onSubmit={submit}
        className="mt-3 flex max-w-lg flex-col items-start gap-3 text-sm"
      >
        <label className="flex w-full flex-col gap-1">
          Design name
          <input
            name="name"
            required
            maxLength={120}
            defaultValue={initialName.slice(0, 120)}
            className="border-border-neutral-secondary bg-bg-neutral-primary rounded-md border px-2 py-2"
          />
        </label>
        <label className="flex w-full flex-col gap-1">
          Design goal
          <textarea
            name="goal"
            required
            maxLength={1500}
            rows={3}
            className="border-border-neutral-secondary bg-bg-neutral-primary rounded-md border px-2 py-2"
          />
        </label>
        {error && (
          <p role="alert" className="text-text-error-primary">
            {error}
          </p>
        )}
        <Button type="submit" disabled={pending}>
          {pending ? "Creating design…" : "Create editable design"}
        </Button>
      </form>
    </details>
  );
}
