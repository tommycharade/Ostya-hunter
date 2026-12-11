"use client";

import { useEffect, useEffectEvent } from "react";

export function useArchitectureJobPolling(
  scan: string,
  jobId: string | undefined,
  interval: number,
  check: (
    scan: string,
    jobId: string,
    elapsed: number,
    active: () => boolean,
  ) => Promise<boolean>,
) {
  const checkJob = useEffectEvent(check);
  useEffect(() => {
    if (!jobId) return;
    const id = jobId;
    let running = true;
    let timer: number;
    const start = Date.now();
    async function poll() {
      const repeat = await checkJob(
        scan,
        id,
        Date.now() - start,
        () => running,
      );
      if (running && repeat) timer = window.setTimeout(poll, interval);
    }
    timer = window.setTimeout(poll, interval);
    return () => {
      running = false;
      window.clearTimeout(timer);
    };
  }, [interval, jobId, scan]);
}
