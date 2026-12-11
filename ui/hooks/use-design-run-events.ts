"use client";

import { useEffect, useEffectEvent } from "react";

import type { DesignRun } from "@/actions/architecture/design-runs";

type RunEvent = {
  state: DesignRun["attributes"]["state"];
  revision: string | null;
  text: string;
  reason: string;
};

export function useDesignRunEvents(
  design: string,
  run: string | undefined,
  onEvent: (event: RunEvent) => void,
  onReconnect: () => void,
) {
  const receive = useEffectEvent(onEvent);
  const reconnect = useEffectEvent(onReconnect);
  useEffect(() => {
    if (!run) return;
    const source = new EventSource(
      `/api/architecture/designs/${design}/runs/${run}/events`,
    );
    source.onmessage = (event) => {
      try {
        const next = JSON.parse(event.data) as RunEvent;
        receive(next);
        if (next.state !== "queued" && next.state !== "running") source.close();
      } catch {
        reconnect();
      }
    };
    source.onerror = () => reconnect();
    return () => source.close();
  }, [design, run]);
}
