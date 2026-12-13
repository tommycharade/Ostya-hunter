"use client";

import { useState, useTransition } from "react";

import { Button, Input } from "@/components/shadcn";

import { updateIssue } from "../_actions/operations";
import type { Detection } from "../_types/operations";

export function IssueControls({
  notice,
  issue,
}: {
  notice: string;
  issue: Detection;
}) {
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [busy, run] = useTransition();
  function change(action: string) {
    run(async () => {
      setMessage("");
      const ok = await updateIssue(notice, issue.id, action, reason);
      setMessage(
        ok
          ? "Updated. Only a fresh check can resolve this issue."
          : "Update failed. Check access and try again.",
      );
      if (ok) setReason("");
    });
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {!issue.acknowledged && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => change("acknowledge")}
          >
            Acknowledge
          </Button>
        )}
        {!issue.assigned && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => change("assign_to_me")}
          >
            Assign to me
          </Button>
        )}
        {issue.muted && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => change("unmute")}
          >
            Unmute and request recheck
          </Button>
        )}
      </div>
      {!issue.muted && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1 basis-52">
            <Input
              aria-label="Reason for muting"
              placeholder="Reason for muting"
              value={reason}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !reason.trim()}
            onClick={() => change("mute")}
          >
            Mute for one hour
          </Button>
        </div>
      )}
      <p role="status" className="text-text-neutral-secondary text-sm">
        {busy ? "Updating…" : message}
      </p>
    </div>
  );
}
