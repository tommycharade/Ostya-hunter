"use client";

import { useTheme } from "next-themes";
import { useState } from "react";

import {
  canvasProtocol,
  type WorkloadCanvasPayload,
} from "@/architect-canvas/protocol";
import { Button } from "@/components/shadcn";
import {
  workloadMap,
  type WorkloadView,
} from "@/lib/architecture/workload-map";

interface Props {
  view: WorkloadView;
  selected: string | null;
  select: (key: string | null) => void;
  mode: string;
}

export function DeploymentCanvas({ view, selected, select, mode }: Props) {
  const [expanded, setExpanded] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const { resolvedTheme } = useTheme();
  const { nodes, links, useGroups, resources } = workloadMap(
    view,
    expanded,
    selected,
    mode,
  );
  const payload: WorkloadCanvasPayload = {
    title: view.title,
    direction: view.layout?.direction,
    nodes: resources,
    links,
    selected,
    dark: resolvedTheme === "dark",
  };

  function connect(frame: HTMLIFrameElement | null) {
    if (!frame) return;
    const origin = window.location.origin;
    const target = frame.contentWindow;
    const send = () =>
      target?.postMessage(
        { protocol: canvasProtocol, type: "workload", payload },
        origin,
      );
    const timeout = window.setTimeout(() => setFailed(true), 15000);
    function receive(event: MessageEvent) {
      if (
        event.source !== target ||
        event.origin !== origin ||
        event.data?.protocol !== canvasProtocol
      )
        return;
      const { type, key } = event.data;
      if (type === "ready") send();
      if (type === "workload-ready" || type === "invalid") {
        window.clearTimeout(timeout);
        setFailed(type === "invalid");
      }
      if (type !== "inspect") return;
      if (key === null) {
        select(null);
        return;
      }
      const node = nodes.find((n) => n.key === key);
      if (!node) return;
      if (node.members.length > 1)
        setExpanded((old) => (old.includes(key) ? old : [...old, key]));
      else select(node.members[0].key);
    }
    window.addEventListener("message", receive);
    frame.addEventListener("load", send);
    send();
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener("message", receive);
      frame.removeEventListener("load", send);
    };
  }
  return (
    <section
      aria-label="Architecture diagram"
      className="border-border-neutral-secondary min-w-0 overflow-hidden rounded-lg border"
    >
      <div className="border-border-neutral-secondary text-text-neutral-secondary flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-xs">
        <span>
          {view.nodes.length}{" "}
          {view.nodes.length === 1 ? "resource" : "resources"} ·{" "}
          {view.edges.length}{" "}
          {view.edges.length === 1 ? "connection" : "connections"}
        </span>
        {useGroups && (
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              select(null);
              setExpanded([]);
            }}
          >
            Collapse groups
          </Button>
        )}
      </div>
      {failed ? (
        <div role="alert" className="space-y-3 p-4 text-sm">
          <p>
            Unable to open the Architect canvas. Select a resource above to
            inspect findings and data coverage.
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setFailed(false);
              retry((n) => n + 1);
            }}
          >
            Retry diagram
          </Button>
        </div>
      ) : resources.length ? (
        <iframe
          key={attempt}
          ref={connect}
          src="/architect-canvas/index.html"
          title="Ostya Architect workload canvas"
          className="block h-[min(68dvh,850px)] min-h-[440px] w-full border-0"
        />
      ) : (
        <p role="status" className="p-4 text-sm">
          No visible resources in this environment.
        </p>
      )}
    </section>
  );
}
