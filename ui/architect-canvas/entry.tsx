import { createRoot } from "react-dom/client";
import { Toaster } from "sonner";

import {
  architectDesignSchema,
  validateArchitectProvider,
} from "./upstream/shared/architecture";
import { emptyAccountSecurity } from "./upstream/shared/design-security";
import { ArchitectureCanvas } from "./upstream/src/components/architecture-canvas";
import { TooltipProvider } from "./upstream/src/components/ui/tooltip";
import type { Project, Revision } from "./upstream/src/lib/demo";
import { bindEmbeddedLayoutProject } from "./upstream/src/lib/diagram-layout-store";
import {
  canvasProtocol,
  type CanvasAction,
  type CanvasPayload,
} from "./protocol";
import "./upstream/src/index.css";
import "./upstream/src/app.css";
import "./embed.css";
import { WorkloadCanvas } from "./workload-canvas";

const root = createRoot(document.getElementById("root")!);
const origin = window.location.origin;
const post = (action: CanvasAction) =>
  window.parent.postMessage({ protocol: canvasProtocol, ...action }, origin);
const unavailable = () => {};
const embedded = window.parent !== window;
let readyPoll: number | undefined;
let startupTimeout: number | undefined;
let displayed: string | undefined;

root.render(
  <p className="canvas-message" role="status">
    {embedded
      ? "Opening architecture…"
      : "Open a saved design to view its architecture."}
  </p>,
);

function showCanvas(data: CanvasPayload) {
  const design = architectDesignSchema.parse(data.design);
  validateArchitectProvider(design, data.provider);
  const revision: Revision = {
    id: data.source.revisionId,
    number: data.revisionNumber,
    title: design.graph.title,
    createdAt: data.createdAt,
    architecture: {
      multiZone: false,
      cache: false,
      firewall: false,
      region: data.region,
      design,
    },
  };
  const project: Project = {
    id: data.projectId,
    name: data.name,
    description: design.summary,
    region: data.region,
    provider: data.provider,
    kind: "architecture",
    revisions: [revision],
    messages: [],
  };

  bindEmbeddedLayoutProject(project, data.historical);
  root.render(
    <TooltipProvider>
      <ArchitectureCanvas
        key={revision.id}
        project={project}
        revision={revision}
        historical={data.historical}
        pending={false}
        accountSecurity={emptyAccountSecurity()}
        architecturalProfile={null}
        embeddedSource={data.source}
        onLatest={() => post({ type: "latest" })}
        onHistory={() => post({ type: "history" })}
        onAskService={({ serviceId }, intent) =>
          post({ type: "discuss", serviceId, intent })
        }
        onAskTechnical={unavailable}
        onCostAssumptions={unavailable}
        onResolveCost={unavailable}
        onSecuritySettings={unavailable}
        onSecuritySelection={unavailable}
        onResolveSecurity={unavailable}
      />
      <Toaster />
    </TooltipProvider>,
  );
}

window.addEventListener("message", (event: MessageEvent) => {
  if (
    event.source !== window.parent ||
    event.origin !== origin ||
    event.data?.protocol !== canvasProtocol ||
    !["design", "workload"].includes(event.data?.type)
  )
    return;

  try {
    if (event.data.type === "workload") {
      const payload = event.data.payload;
      if (
        !Array.isArray(payload?.nodes) ||
        !payload.nodes.length ||
        !Array.isArray(payload.links)
      )
        throw new Error("Invalid workload");
      window.clearInterval(readyPoll);
      window.clearTimeout(startupTimeout);
      root.render(
        <TooltipProvider>
          <WorkloadCanvas
            payload={payload}
            inspect={(key) => post({ type: "inspect", key })}
          />
        </TooltipProvider>,
      );
      post({ type: "workload-ready" });
      return;
    }
    const data: CanvasPayload = event.data.payload;
    const identity = JSON.stringify([
      data.projectId,
      data.source.revisionId,
      data.source.revisionDigest,
      data.historical,
    ]);
    if (identity === displayed) return;
    showCanvas(data);
    displayed = identity;
    window.clearInterval(readyPoll);
    window.clearTimeout(startupTimeout);
  } catch {
    root.render(
      <p className="canvas-message" role="alert">
        This revision could not be opened in the canvas.
      </p>,
    );
    post({ type: "invalid" });
  }
});

if (embedded) {
  const ready = () => post({ type: "ready" });
  ready();
  // The frame can load before the server-rendered host hydrates.
  readyPoll = window.setInterval(ready, 250);
  startupTimeout = window.setTimeout(() => {
    window.clearInterval(readyPoll);
    root.render(
      <p className="canvas-message" role="alert">
        Reload the design to reconnect the canvas.
      </p>,
    );
  }, 15000);
}
