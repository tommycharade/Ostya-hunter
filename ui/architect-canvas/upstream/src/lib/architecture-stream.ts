import { cloudMode, watchCloudRun } from "./cloud-client";
import type { ArchitectureRun, ArchitectureStreamUpdate } from "../../shared/architecture";

type EventConnection = Pick<EventSource, "addEventListener" | "close" | "onerror" | "onopen">;
export function watchArchitectureRun(
  projectId: string, runId: string, signal: AbortSignal,
  onProgress: (update: Extract<ArchitectureStreamUpdate, {type: "progress"}>) => void,
  connect: (url: string) => EventConnection = url => new EventSource(url),
): Promise<ArchitectureRun> {
  if (cloudMode) return watchCloudRun(projectId, runId, signal, onProgress);
  return new Promise((resolve, reject) => {
    let source: EventConnection | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    let outageStarted: number | undefined, settled = false;
    const finish = (error?: Error, run?: ArchitectureRun) => {
      if (settled) return; settled = true;
      source?.close(); clearTimeout(timer); signal.removeEventListener("abort", abort);
      if (error) reject(error); else resolve(run!);
    };
    const abort = () => finish(new DOMException("Response stopped", "AbortError"));
    const open = () => {
      if (signal.aborted) return abort();
      try { source = connect(`/api/projects/${projectId}/architecture/${runId}/events`); }
      catch { return finish(new Error("The response stream could not connect. Retry to reconnect to this response.")); }
      const connection = source;
      source.onopen = () => { if (source === connection) outageStarted = undefined; };
      source.addEventListener("update", event => {
        if (settled || signal.aborted || source !== connection) return;
        try {
          const update: ArchitectureStreamUpdate = JSON.parse((event as MessageEvent).data);
          if (update.type === "progress" && update.runId === runId && update.projectId === projectId && typeof update.text === "string" && typeof update.stage === "string") {
            onProgress(update);
          } else if (update.type === "result" && update.run.id === runId && update.run.projectId === projectId && update.run.state !== "running") finish(undefined, update.run);
          else throw new Error("Unexpected stream event");
        } catch { finish(new Error("The response stream was interrupted. Retry to reconnect; your diagram is unchanged.")); }
      });
      source.onerror = () => {
        if (settled || source !== connection) return;
        connection.close(); source = undefined; outageStarted ??= Date.now();
        if (Date.now() - outageStarted >= 15000) return finish(new Error("The response stream disconnected. Retry to reconnect to the same response."));
        timer = setTimeout(open, 1000);
      };
    };
    signal.addEventListener("abort", abort, { once: true });
    open();
  });
}
