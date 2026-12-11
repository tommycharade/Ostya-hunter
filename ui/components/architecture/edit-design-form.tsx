"use client";

import { usePathname, useRouter } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";

import {
  type DesignRevision,
  saveDesignRevision,
} from "@/actions/architecture/designs";
import type { ArchitectureProfile } from "@/actions/architecture/profiles";
import { Button } from "@/components/shadcn";

const fields = [
  "purpose",
  "capacity",
  "runtime",
  "network",
  "security",
  "notes",
] as const;

export function EditDesignForm({
  design,
  revision,
  profiles,
}: {
  design: string;
  revision: DesignRevision;
  profiles: ArchitectureProfile[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [operation, setOperation] = useState<"detail" | "confirm" | "profile">(
    "detail",
  );
  const [message, setMessage] = useState("");
  const [pending, transition] = useTransition();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = new FormData(form);
    transition(async () => {
      setMessage("");
      const result = await saveDesignRevision({
        design,
        base: revision.id,
        operation,
        resource: String(input.get("resource") ?? ""),
        request: String(input.get("request") ?? ""),
        value: String(input.get("value") ?? ""),
        field: String(input.get("field") ?? ""),
        profile: String(input.get("profile") ?? "default"),
      });
      if (result === "saved") {
        form.reset();
        setMessage("Revision saved.");
        router.replace(pathname, { scroll: false });
        router.refresh();
      } else if (result === "conflict") {
        setMessage(
          "Another edit was saved. Review the current revision before submitting again.",
        );
        router.refresh();
      } else {
        setMessage(
          "The edit could not be saved. Check the selection and try again.",
        );
      }
    });
  }

  return (
    <form onSubmit={submit} className="flex max-w-2xl flex-col gap-3 text-sm">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex min-w-0 flex-col gap-1">
          Action
          <select
            value={operation}
            onChange={(event) =>
              setOperation(
                event.target.value as "detail" | "confirm" | "profile",
              )
            }
            className="border-border-neutral-secondary bg-bg-neutral-primary rounded-md border px-2 py-2"
          >
            <option value="detail">Propose a design detail</option>
            <option value="confirm">Confirm application behaviour</option>
            <option value="profile">Choose an architectural profile</option>
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          Resource
          <select
            name="resource"
            required={operation !== "profile"}
            disabled={operation === "profile"}
            className="border-border-neutral-secondary bg-bg-neutral-primary rounded-md border px-2 py-2"
          >
            {revision.payload.graph.resources.map((resource) => (
              <option key={resource.id} value={resource.id}>
                {resource.source.nativeId.split(/[:/]/).pop()}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="flex flex-col gap-1">
        Architectural profile
        <select
          name="profile"
          defaultValue={revision.payload.profileChoice ?? "default"}
          className="border-border-neutral-secondary bg-bg-neutral-primary rounded-md border px-2 py-2"
        >
          <option value="default">Use the cloud default</option>
          <option value="none">Opt out for this design</option>
          {profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.attributes.name}
            </option>
          ))}
        </select>
      </label>
      {operation === "detail" && (
        <label className="flex flex-col gap-1">
          Design field
          <select
            name="field"
            className="border-border-neutral-secondary bg-bg-neutral-primary rounded-md border px-2 py-2"
          >
            {fields.map((field) => (
              <option key={field} value={field}>
                {field}
              </option>
            ))}
          </select>
        </label>
      )}
      {operation !== "profile" && (
        <label className="flex flex-col gap-1">
          {operation === "confirm" ? "Confirmed behaviour" : "Proposed detail"}
          <textarea
            name="value"
            required
            maxLength={1500}
            rows={3}
            className="border-border-neutral-secondary bg-bg-neutral-primary rounded-md border px-2 py-2"
          />
        </label>
      )}
      <label className="flex flex-col gap-1">
        Reason for this edit
        <textarea
          name="request"
          required
          maxLength={2000}
          rows={2}
          className="border-border-neutral-secondary bg-bg-neutral-primary rounded-md border px-2 py-2"
        />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save revision"}
        </Button>
        <p role="status" className="text-text-neutral-secondary">
          {message}
        </p>
      </div>
    </form>
  );
}
