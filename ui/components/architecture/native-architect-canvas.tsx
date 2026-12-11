"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import {
  canvasProtocol,
  type CanvasPayload,
} from "@/architect-canvas/protocol";

export function NativeArchitectCanvas({
  payload,
  serviceLabels,
}: {
  payload: CanvasPayload;
  serviceLabels: Record<string, string>;
}) {
  const router = useRouter();
  const [failed, setFailed] = useState(false);

  function connectFrame(frame: HTMLIFrameElement | null) {
    if (!frame) return;
    const connectedFrame = frame;
    function receive(event: MessageEvent) {
      const origin = window.location.origin;
      if (
        event.source !== connectedFrame.contentWindow ||
        event.origin !== origin ||
        event.data?.protocol !== canvasProtocol
      )
        return;

      const message = event.data;
      switch (message.type) {
        case "ready":
          connectedFrame.contentWindow?.postMessage(
            { protocol: canvasProtocol, type: "design", payload },
            origin,
          );
          break;
        case "invalid":
          setFailed(true);
          break;
        case "history": {
          const target = document.getElementById("design-revision-history");
          target?.focus();
          target?.scrollIntoView({ block: "start" });
          break;
        }
        case "latest":
          if (payload.historical)
            router.replace(`/workloads/designs/${payload.projectId}`);
          break;
        case "discuss": {
          if (
            payload.historical ||
            typeof message.serviceId !== "string" ||
            !Object.hasOwn(serviceLabels, message.serviceId) ||
            (message.intent !== "explain" && message.intent !== "change")
          )
            return;
          const input = document.querySelector<HTMLTextAreaElement>(
            "#design-architect-request",
          );
          if (!input) return;
          if (!input.value.trim()) {
            const service = serviceLabels[message.serviceId].slice(0, 120);
            input.value =
              message.intent === "explain"
                ? `Explain ${service} in this design and cite the saved scan evidence.`
                : `Help me update ${service} in this design. `;
          }
          input.focus();
          input.scrollIntoView({ block: "center" });
          break;
        }
      }
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }

  return (
    <>
      <iframe
        ref={connectFrame}
        title="Ostya Architect canvas"
        src="/architect-canvas/index.html"
        onLoad={(event) =>
          event.currentTarget.contentWindow?.postMessage(
            { protocol: canvasProtocol, type: "design", payload },
            window.location.origin,
          )
        }
        className="border-border-neutral-secondary h-[min(76dvh,860px)] min-h-[540px] w-full rounded-md border"
      />
      {failed && (
        <p className="text-sm" role="status">
          The source evidence and revision history are available on this page.
        </p>
      )}
    </>
  );
}
