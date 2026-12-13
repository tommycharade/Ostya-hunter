"use client";

import { useSession } from "next-auth/react";
import { type ReactNode, useSyncExternalStore } from "react";

let generation = 0;
function subscribe(refresh: () => void) {
  function invalidate() {
    generation += 1;
    refresh();
  }
  function restore(event: PageTransitionEvent) {
    if (event.persisted) invalidate();
  }
  const channel =
    typeof BroadcastChannel === "function"
      ? new BroadcastChannel("ostya-workspace-changed")
      : undefined;
  channel?.addEventListener("message", invalidate);
  window.addEventListener("pageshow", restore);
  return () => {
    channel?.close();
    window.removeEventListener("pageshow", restore);
  };
}

// Drop the entire old conversation, including pending requests, before displaying another workspace.
export function OrganisationBoundary({
  scope,
  discovery = false,
  children,
}: {
  scope: string | null;
  discovery?: boolean;
  children: ReactNode;
}) {
  const { data, status } = useSession();
  const changed = useSyncExternalStore(
    subscribe,
    () => generation,
    () => 0,
  );
  if (status === "loading")
    return <p role="status">Checking workspace access…</p>;
  if (
    changed ||
    !scope ||
    !data?.tenantId ||
    !data.userId ||
    data.error ||
    scope !== data.tenantId + ":" + data.userId
  ) {
    return (
      <p role="status">
        Your session has changed.{" "}
        <a
          className="underline"
          href={discovery ? "/data-discovery" : "/agents"}
        >
          {discovery ? "Reload Data Discovery" : "Reload Agents"}
        </a>
      </p>
    );
  }
  return children;
}
