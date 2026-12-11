"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState, useTransition } from "react";

import {
  type ArchitectureProfile,
  saveArchitectureProfile,
} from "@/actions/architecture/profiles";
import { Button } from "@/components/shadcn";

const compute = [
  ["any", "Any compute"],
  ["serverless", "Serverless functions"],
  ["eks", "Amazon EKS"],
  ["ecs", "Amazon ECS"],
  ["aks", "Azure Kubernetes Service"],
] as const;
const fieldStyle =
  "border-border-neutral-secondary bg-bg-neutral-primary text-text-neutral-primary rounded-md border px-2 py-2";

export function EditProfile({ profile }: { profile?: ArchitectureProfile }) {
  const router = useRouter();
  const [message, setMessage] = useState("");
  const [saving, transition] = useTransition();
  const previous = profile?.attributes;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const selected = String(values.get("compute"));
    const preference =
      compute.find(([value]) => value === selected)?.[0] ?? "any";
    transition(async () => {
      setMessage("");
      const saved = await saveArchitectureProfile(
        {
          cloud:
            previous?.cloud ??
            (values.get("cloud") === "azure" ? "azure" : "aws"),
          name: String(values.get("name")),
          region: String(values.get("region") ?? ""),
          compute: preference,
          principles: String(values.get("principles") ?? "")
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean),
          is_default: values.has("default"),
        },
        profile?.id,
      );
      setMessage(
        saved
          ? "Profile saved."
          : "The profile could not be saved. Check its region, compute and principles.",
      );
      if (saved) {
        if (!profile) form.reset();
        router.refresh();
      }
    });
  }

  return (
    <form className="flex max-w-xl flex-col gap-3 text-sm" onSubmit={submit}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          Name
          <input
            name="name"
            className={fieldStyle}
            required
            maxLength={80}
            defaultValue={previous?.name}
          />
        </label>
        <label className="flex flex-col gap-1">
          Cloud
          <select
            name="cloud"
            className={fieldStyle}
            defaultValue={previous?.cloud ?? "aws"}
            disabled={Boolean(profile)}
          >
            <option value="aws">AWS</option>
            <option value="azure">Azure</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          Pinned region
          <input
            name="region"
            className={fieldStyle}
            maxLength={80}
            defaultValue={previous?.region}
          />
        </label>
        <label className="flex flex-col gap-1">
          Compute
          <select
            name="compute"
            className={fieldStyle}
            defaultValue={previous?.compute ?? "any"}
          >
            {compute.map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="flex flex-col gap-1">
        Principles, one per line
        <textarea
          name="principles"
          className={fieldStyle}
          rows={4}
          defaultValue={previous?.principles.join("\n")}
        />
      </label>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          name="default"
          defaultChecked={previous?.is_default}
        />
        Use as this cloud’s default
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={saving}>
          {saving ? "Saving…" : "Save profile"}
        </Button>
        <p role="status">{message}</p>
      </div>
    </form>
  );
}
