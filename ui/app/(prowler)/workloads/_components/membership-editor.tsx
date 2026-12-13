"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import {
  applyMembership,
  deployedWorkloads,
  searchWorkloadResources,
} from "@/actions/architecture/workloads";
import { Button, Input } from "@/components/shadcn";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/shadcn/dialog";
import { useMountEffect } from "@/hooks/use-mount-effect";
import {
  diagramLink,
  type Workload,
  type WorkloadView,
} from "@/lib/architecture/workload-map";
import { cn } from "@/lib/utils";

const options = [
  ["confirm", "Confirm membership"],
  ["dismiss", "Dismiss suggestions"],
  ["rename", "Rename workload"],
  ["rename_environment", "Rename environment"],
  ["add", "Add resources"],
  ["remove", "Remove resources"],
  ["move", "Move to another environment"],
  ["share", "Share with another workload"],
  ["new_environment", "Move to a new environment"],
  ["split", "Split into a new workload"],
  ["merge", "Merge into another environment"],
];
export const selectClass =
  "bg-bg-neutral-primary border-border-neutral-secondary max-w-full truncate rounded-lg border px-2 py-2 text-sm focus-visible:ring-2 focus-visible:ring-button-primary";
interface Props {
  app: Workload;
  view: WorkloadView;
  initial: string;
  selected: string | null;
  close: (saved?: boolean) => void;
}
interface Choice {
  key: string;
  name: string;
  account: string;
  service: string;
}
export function MembershipEditor({
  app,
  view,
  initial,
  selected,
  close,
}: Props) {
  const router = useRouter();
  const [action, setAction] = useState(initial);
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Choice[]>([]);
  const [page, setPage] = useState(1);
  const [targets, setTargets] = useState<Workload[]>([]);
  const [target, setTarget] = useState("");
  const [ids, setIds] = useState<string[]>(selected ? [selected] : []);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const other = ["move", "merge", "share"].includes(action);
  const named = [
    "rename",
    "rename_environment",
    "new_environment",
    "split",
  ].includes(action);
  const choose = !["rename", "rename_environment", "merge"].includes(action);
  function search(term: string, n: number) {
    start(async () => {
      const batch = await searchWorkloadResources(term, n);
      if (batch) {
        setResults(batch);
        setPage(n);
        setError("");
      } else setError("Inventory unavailable. Retry your search.");
    });
  }
  useMountEffect(() => {
    let active = true;
    async function load() {
      const choices: Workload[] = [];
      for (let n = 1; ; n++) {
        const next = await deployedWorkloads(n);
        if (!active) return;
        if (!next) {
          setError("Other workloads unavailable. Reopen to retry.");
          return;
        }
        choices.push(...next.rows);
        if (!next.more) break;
      }
      setTargets(choices);
    }
    void load();
    return () => {
      active = false;
    };
  });
  const destinations = targets.flatMap((a) =>
    a.environments
      .filter((e) => e.editable && e.key !== view.key)
      .map((e) => ({ ...e, app: a.name })),
  );
  const destination = destinations.find((e) => e.key === target);
  const available =
    action === "add"
      ? results.filter(
          (n) => !view.nodes.some((current) => current.key === n.key),
        )
      : view.nodes.filter(
          (n) =>
            action !== "dismiss" || n.membership === "suggested" || n.review,
        );
  function save() {
    start(async () => {
      setError("");
      const saved = await applyMembership(app.id, {
        key: view.key,
        action,
        revision_id: view.revision,
        selection: choose ? ids : [],
        ...(named ? { name: name.trim() } : {}),
        ...(other ? { target, target_revision: destination?.revision } : {}),
      });
      if (!saved.id) {
        setError(saved.error ?? "Could not save.");
        return;
      }
      close(true);
      if (
        ["remove", "dismiss"].includes(action) &&
        ids.length === view.nodes.length
      )
        router.push("/workloads");
      else if (saved.environment !== view.key)
        router.push(diagramLink(saved.id, saved.environment));
      else router.refresh();
    });
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Manage workload</DialogTitle>
          <DialogDescription>
            {app.name} · {view.title}. Changes affect Hunter only. AWS resources
            and earlier views stay unchanged.
          </DialogDescription>
        </DialogHeader>
        <label className="grid gap-2 text-sm">
          Change
          <select
            value={action}
            className={selectClass}
            onChange={(e) => {
              const value = e.target.value;
              setAction(value);
              setError("");
              setName("");
              setIds([]);
              setTarget("");
              if (value === "add") search("", 1);
            }}
          >
            {options.map(([k, title]) => (
              <option key={k} value={k}>
                {title}
              </option>
            ))}
          </select>
        </label>
        {named && (
          <label className="grid gap-2 text-sm">
            New name
            <Input
              required
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        )}
        {other && (
          <label className="grid gap-2 text-sm">
            Destination
            <select
              className={selectClass}
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            >
              <option value="">Choose a workload and environment</option>
              {destinations.map((d) => (
                <option key={d.key} value={d.key}>
                  {d.app} · {d.title}
                </option>
              ))}
            </select>
          </label>
        )}
        {action === "add" && (
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              search(query, 1);
            }}
          >
            <Input
              aria-label="Search inventory"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoComplete="off"
              name="resourceQuery"
              placeholder="Resource name"
            />
            <Button disabled={pending} variant="outline">
              Search
            </Button>
          </form>
        )}
        {choose && (
          <fieldset className="grid min-w-0 gap-2">
            <legend className="text-sm font-medium">
              Resources · {ids.length} selected
            </legend>
            <div className="border-border-neutral-secondary grid max-h-52 overflow-auto rounded-lg border">
              {available.map((n) => (
                <label
                  key={n.key}
                  className={cn(
                    "flex items-center gap-3 px-3 py-2 text-sm",
                    ids.includes(n.key) && "bg-bg-neutral-tertiary",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={ids.includes(n.key)}
                    onChange={(e) =>
                      setIds(
                        e.target.checked
                          ? [...ids, n.key]
                          : ids.filter((k) => k !== n.key),
                      )
                    }
                  />
                  <span className="min-w-0 break-words">
                    {n.name}
                    <span className="text-text-neutral-secondary block text-xs">
                      {n.account} · {n.service}
                    </span>
                  </span>
                </label>
              ))}
              {!available.length && (
                <p className="p-3 text-sm">No matching resources.</p>
              )}
            </div>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="xs"
                onClick={() => setIds(available.map((n) => n.key))}
              >
                Select listed
              </Button>
              {action === "add" && page > 1 && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => search(query, page - 1)}
                >
                  Previous
                </Button>
              )}
              {action === "add" && results.length === 20 && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => search(query, page + 1)}
                >
                  Next
                </Button>
              )}
            </div>
          </fieldset>
        )}
        <p className="text-text-neutral-secondary text-sm">
          {options.find((o) => o[0] === action)?.[1]}
          {choose
            ? " · " + ids.length + " of " + view.nodes.length + " resources"
            : action === "merge"
              ? " · All " + view.nodes.length + " resources"
              : ""}
          {destination
            ? " → " + destination.app + " · " + destination.title
            : ""}
        </p>
        {error && (
          <p role="alert" className="text-text-error-primary text-sm">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => close()} disabled={pending}>
            Cancel
          </Button>
          <Button
            disabled={
              pending ||
              (named && !name.trim()) ||
              (other && !destination) ||
              (choose && !ids.length)
            }
            onClick={save}
          >
            {pending ? "Saving…" : "Apply change"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
