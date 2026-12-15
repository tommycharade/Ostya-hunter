"use client";

import { ArrowLeft, History, Settings2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { workloadLayout } from "@/actions/architecture/workloads";
import {
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn";
import { useArchitectureJobPolling } from "@/hooks/use-architecture-job-polling";
import { useMountEffect } from "@/hooks/use-mount-effect";
import {
  diagramLink,
  revisionTimestamp,
  summarise,
  type Workload,
  type WorkloadView,
} from "@/lib/architecture/workload-map";
import { cn } from "@/lib/utils";

import { DeploymentCanvas } from "./deployment-canvas";
import { MembershipEditor } from "./membership-editor";
import { ResourceInspector, stamp } from "./resource-inspector";

interface Props {
  app: Workload;
  initial: WorkloadView;
  focus?: string;
}

export function WorkloadScreen({ app, initial, focus }: Props) {
  const router = useRouter();
  const initialNode = initial.nodes.find(
    (n) =>
      n.key === focus ||
      n.resource === focus ||
      (focus && n.discoverySource === focus),
  );
  const [selected, select] = useState<string | null>(initialNode?.key ?? null);
  const [selectedMode, setMode] = useState("Overview");
  const mode = initial.discoveryRead ? selectedMode : "Security";
  const [editing, edit] = useState("");
  const [layout, setLayout] = useState(initial.layout);
  const [message, setMessage] = useState("");
  const view = { ...initial, layout };
  const node = view.nodes.find((n) => n.key === selected);
  const totals = summarise(view.nodes);
  const auto =
    initial.editable &&
    !!initial.revision &&
    ["eligible", "queued", "running"].includes(initial.layout?.state ?? "");
  useMountEffect(() => {
    let active = true;
    if (auto && initial.revision)
      void workloadLayout(app.id, initial.key, initial.revision).then(
        (next) => {
          if (active) setLayout(next ?? { state: "failed" });
        },
      );
    return () => {
      active = false;
    };
  });
  const running = auto && ["queued", "running"].includes(layout?.state ?? "");
  useArchitectureJobPolling(
    app.id,
    running ? view.key : undefined,
    3500,
    async (id, key, elapsed, active) => {
      const next =
        elapsed < 90000 && initial.revision
          ? await workloadLayout(id, key, initial.revision)
          : null;
      if (active()) setLayout(next ?? { state: "failed" });
      return next?.state === "queued" || next?.state === "running";
    },
  );
  const status =
    layout?.state === "ready"
      ? "Architect layout"
      : running
        ? "Architect is arranging the diagram…"
        : layout?.state === "failed" || layout?.state === "limited"
          ? "Architect unavailable · Scan layout"
          : "Scan layout";
  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <Link
            className="text-text-neutral-secondary inline-flex items-center gap-1 text-xs hover:underline"
            href="/workloads"
          >
            <ArrowLeft className="size-3" />
            Workloads
          </Link>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight break-words">
            {app.name}
          </h1>
          <p className="text-text-neutral-secondary mt-1 text-xs">
            {view.reason} · Last scan {stamp(view.updated)} · {status}
          </p>
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          <Select
            value={view.key}
            onValueChange={(environment) =>
              router.push(
                diagramLink(
                  app.id,
                  environment,
                  undefined,
                  view.at ?? undefined,
                ),
              )
            }
          >
            <SelectTrigger
              size="sm"
              iconSize="sm"
              className="w-auto max-w-full"
              aria-label="Environment"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {app.environments.map((env) => (
                <SelectItem key={env.key} value={env.key}>
                  {env.title}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {view.at ? (
            <Button asChild variant="outline">
              <Link href={diagramLink(app.id, view.key, node?.key)}>
                Latest results
              </Link>
            </Button>
          ) : (
            <Select
              value=""
              onValueChange={(at) =>
                router.push(diagramLink(app.id, view.key, node?.key, at))
              }
              disabled={!view.history.length}
            >
              <SelectTrigger
                size="sm"
                iconSize="sm"
                aria-label="View history"
                className="w-auto max-w-full"
              >
                <History className="size-4 shrink-0" aria-hidden="true" />
                <SelectValue placeholder="Latest results" />
              </SelectTrigger>
              <SelectContent width="wide" align="end">
                {view.history.map((h) => (
                  <SelectItem key={h.at} value={h.at}>
                    {revisionTimestamp(h.at)} · {h.reason}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {view.editable && (
            <Button size="sm" variant="outline" onClick={() => edit("confirm")}>
              <Settings2 />
              Manage
            </Button>
          )}
        </div>
      </div>
      {view.partial && (
        <p role="status" className="text-text-warning-primary text-sm">
          Partial view · Read only. Totals reflect the resources you can access.
        </p>
      )}
      {view.at && (
        <p role="status" className="text-text-warning-primary text-sm">
          Historical view · {revisionTimestamp(view.at)} · Read only
        </p>
      )}
      {focus && !initialNode && (
        <p role="status">
          The linked resource is no longer available in this view.
        </p>
      )}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
      <div
        className={cn(
          "border-border-neutral-secondary bg-bg-neutral-primary grid min-w-0 grid-cols-2 gap-4 rounded-xl border p-4 text-sm",
          view.discoveryRead ? "lg:grid-cols-4" : "lg:grid-cols-3",
        )}
      >
        <div>
          <p className="text-text-neutral-secondary text-xs">
            Confirmed findings
          </p>
          <strong
            className={cn(
              "mt-1 block text-xl tabular-nums",
              totals.confirmed > 0 && "text-text-error-primary",
            )}
          >
            {totals.confirmed}
          </strong>
        </div>
        <div>
          <p className="text-text-neutral-secondary text-xs">
            On suggested resources
          </p>
          <strong className="mt-1 block text-xl tabular-nums">
            {totals.suggested}
          </strong>
        </div>
        {view.discoveryRead && (
          <div>
            <p className="text-text-neutral-secondary text-xs">Data detected</p>
            <strong className="mt-1 block break-words">
              {totals.categories.join(", ") ||
                (totals.gaps ? "No verified matches" : "No reported matches")}
            </strong>
          </div>
        )}
        <div className={cn(!view.discoveryRead && "col-span-2 lg:col-span-1")}>
          <p className="text-text-neutral-secondary text-xs">Coverage gaps</p>
          <strong className="mt-1 block">
            {view.discoveryRead && `${totals.gaps} data · `}
            {totals.unchecked} security
          </strong>
        </div>
      </div>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        {view.discoveryRead && (
          <div className="flex gap-1" role="group" aria-label="Diagram view">
            {["Overview", "Security", "Data"].map((m) => (
              <Button
                key={m}
                size="sm"
                aria-pressed={m === mode}
                variant={m === mode ? "default" : "ghost"}
                onClick={() => setMode(m)}
              >
                {m}
              </Button>
            ))}
          </div>
        )}
        <Select
          value={selected ?? "all"}
          onValueChange={(value) => select(value === "all" ? null : value)}
        >
          <SelectTrigger
            size="sm"
            iconSize="sm"
            aria-label="Select a resource"
            className="w-64 max-w-full"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent width="wide" align="end">
            <SelectItem value="all">
              All resources ({view.nodes.length})
            </SelectItem>
            {view.nodes.map((n) => (
              <SelectItem key={n.key} value={n.key}>
                {n.review ? "Review · " : ""}
                {n.name} · {n.account}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div
        className={cn(
          "grid min-w-0 items-start gap-3",
          node && "lg:grid-cols-[minmax(0,1fr)_19rem]",
        )}
      >
        <DeploymentCanvas
          view={view}
          mode={mode}
          selected={selected}
          select={select}
        />
        {node && (
          <ResourceInspector
            node={node}
            view={view}
            mode={mode}
            select={select}
            edit={edit}
          />
        )}
      </div>
      <p className="text-text-neutral-secondary text-xs">
        {mode === "Data"
          ? "Data indicators reflect inspected content only."
          : "Badge colours show the highest finding severity."}{" "}
        Connections show configured routes or recorded relationships. Select a
        resource to inspect its findings
        {view.discoveryRead && " and data coverage"}.
      </p>
      {editing && (
        <MembershipEditor
          app={app}
          view={{
            ...view,
            nodes: view.nodes.filter((n) => n.service !== "supabase"),
          }}
          selected={
            view.nodes.find((n) => n.key === selected)?.service === "supabase"
              ? null
              : selected
          }
          initial={editing}
          close={(saved?: boolean) => {
            edit("");
            if (saved) setMessage("Workload updated.");
          }}
        />
      )}
    </div>
  );
}
