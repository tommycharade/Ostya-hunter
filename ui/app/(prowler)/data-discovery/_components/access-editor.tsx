"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/shadcn/button/button";
import { Checkbox } from "@/components/shadcn/checkbox/checkbox";
import { Switch } from "@/components/shadcn/switch/switch";

import {
  type Access,
  labels,
  permitted,
  type Right,
  rights,
  type Rules,
} from "../_lib/access";

export function AccessEditor({
  access,
  save,
}: {
  access: Access;
  save: (rule: Rules) => Promise<boolean>;
}) {
  const [rule, setRule] = useState<Rules>(
    access.rules ?? {
      enabled: false,
      read: [],
      configure: [],
      scan: [],
      evidence: [],
      review: [],
      export: [],
    },
  );
  const [pending, start] = useTransition();
  const [message, setMessage] = useState("");
  if (!access.roles) return null;
  if (access.frozen)
    return (
      <p role="status">Discovery access is frozen for this organisation.</p>
    );

  function toggle(id: string, right: Right) {
    const next = { ...rule };
    const remove = rule[right].includes(id);
    next[right] = remove
      ? rule[right].filter((value) => value !== id)
      : [...rule[right], id];
    if (right === "read" && remove) {
      for (const key of rights)
        next[key] = next[key].filter((value) => value !== id);
    }
    setMessage("");
    setRule(next);
  }

  return (
    <details className="border-border-neutral-secondary mb-6 rounded-lg border p-4">
      <summary className="cursor-pointer text-sm font-semibold">
        Organisation access
      </summary>
      <div className="mt-4 flex flex-col gap-4 text-sm">
        <label className="flex items-center gap-3 font-medium">
          <Switch
            aria-label="Enable Data Discovery"
            checked={rule.enabled}
            disabled={pending}
            onCheckedChange={(enabled) => {
              setMessage("");
              setRule({ ...rule, enabled });
            }}
          />
          Enable Data Discovery
        </label>
        <p className="text-text-neutral-secondary max-w-3xl">
          Grant metadata access first. Each role keeps its existing provider
          visibility and platform permissions. Scheduling requires both source
          configuration and scan access. AWS content access needs a separate
          approval.
        </p>
        {access.roles.map((role) => (
          <fieldset
            key={role.id}
            disabled={pending}
            className="border-border-neutral-secondary grid min-w-0 grid-cols-1 gap-3 border-t py-2 sm:grid-cols-2 xl:grid-cols-3"
          >
            <legend className="pr-2 font-medium [overflow-wrap:anywhere]">
              {role.name}
            </legend>
            {rights.map((right) => (
              <label key={right} className="flex items-center gap-2">
                <Checkbox
                  aria-label={role.name + " · " + labels[right]}
                  checked={rule[right].includes(role.id)}
                  disabled={
                    pending ||
                    (right !== "read" && !rule.read.includes(role.id)) ||
                    (!permitted(role, right) && !rule[right].includes(role.id))
                  }
                  onCheckedChange={() => toggle(role.id, right)}
                />
                {labels[right]}
              </label>
            ))}
          </fieldset>
        ))}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            disabled={pending}
            onClick={() =>
              start(async () => {
                setMessage("");
                setMessage(
                  (await save(rule))
                    ? "Access saved."
                    : "Access could not be saved. Check your organisation and try again.",
                );
              })
            }
          >
            {pending ? "Saving…" : "Save access"}
          </Button>
          {message && <span role="status">{message}</span>}
        </div>
      </div>
    </details>
  );
}
