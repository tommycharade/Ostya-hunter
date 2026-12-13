"use client";

import { useState } from "react";

import { Button } from "@/components/shadcn";
import { Checkbox } from "@/components/shadcn/checkbox/checkbox";

import { date, readable } from "../_lib/assessment";
import type { Source } from "../_lib/schema";

import type { Submit } from "./controls";

const explanation: Record<string, string> = {
  QUEUED: "Follow this run in Scan history.",
  DENIED:
    "The schedule owner lost access. Review permissions before saving a new schedule.",
  PAUSED: "The schedule was paused at this time.",
  STALE: "The policy or source changed. Review the current scope and schedule.",
  MISSED:
    "No eligible delivery arrived within 15 minutes. Hunter skips missed runs.",
  OVERLAP: "Another job was still active for this source.",
  BUDGET:
    "An organisation limit prevented this run. Review usage and policy limits.",
};
interface Props {
  source: string;
  runtime: string;
  schedule: NonNullable<Source["attributes"]["overview"]["schedule"]>;
  connect: boolean;
  canResume: boolean;
  busy: boolean;
  submit: Submit;
}

export function ScheduleStatus({
  source,
  runtime,
  schedule,
  connect,
  canResume,
  busy,
  submit,
}: Props) {
  const [approved, setApproved] = useState(false);
  const { id, paused, recent } = schedule;
  const change = (op: "pause" | "resume") =>
    submit(source, op, {
      runtime,
      previous: id,
      key: crypto.randomUUID(),
      ...(op === "resume" && { confirm_schedule: true }),
    });
  return (
    <div className="bg-bg-neutral-secondary flex min-w-0 basis-full flex-col gap-2 rounded-lg p-4 text-sm">
      {id && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <strong>
              {schedule.frequency === 1 ? "Hourly" : "Daily at 00:00 UTC"} ·
              Policy {schedule.revision}
              {paused ? " · Paused" : ""}
            </strong>
            {connect && !paused && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => change("pause")}
              >
                Pause schedule
              </Button>
            )}
          </div>
          {schedule.next && <p>Next run · {date(schedule.next)}</p>}
          <p>
            {schedule.mode === "sample" ? "Sampled" : "Full"} · Up to{" "}
            {schedule.units} items ·{" "}
            {((schedule.bytes ?? 0) / 1048576).toLocaleString("en-GB", {
              maximumFractionDigits: 5,
            })}{" "}
            MiB · {schedule.seconds} seconds per run
          </p>
          {paused && canResume && (
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-start gap-2">
                <Checkbox
                  checked={approved}
                  disabled={busy}
                  onCheckedChange={(v) => setApproved(v === true)}
                />
                Resume future runs under my access, without backfilling missed
                runs.
              </label>
              <Button
                variant="outline"
                size="sm"
                disabled={busy || !approved}
                onClick={() => change("resume")}
              >
                Resume schedule
              </Button>
            </div>
          )}
        </>
      )}
      {!!recent.length && (
        <details>
          <summary className="cursor-pointer underline underline-offset-4 focus-visible:outline-2">
            Latest scheduled outcome · {readable(recent[0].outcome)}
          </summary>
          <p className="text-text-neutral-secondary mt-2">
            {explanation[recent[0].outcome]}
          </p>
          <ul className="mt-2 flex flex-col gap-2">
            {recent.map((slot) => (
              <li
                className="flex flex-wrap justify-between gap-2"
                key={slot.at}
              >
                <span>
                  {date(slot.at)} · Policy {slot.revision}
                </span>
                <span>{readable(slot.outcome)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
