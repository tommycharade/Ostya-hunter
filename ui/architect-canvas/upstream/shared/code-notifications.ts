import { z } from "zod";
import type { InfrastructureRun } from "./infrastructure/types.ts";

export type CodeNotification = {
  id: string;
  projectId: string;
  mode?: InfrastructureRun["mode"];
  status: "ready" | "failed" | "interrupted";
  recheck: boolean;
  finishedAt: string;
  readAt?: string;
};
export type CodeNotificationFeed = { notifications: CodeNotification[]; activeCount: number };
export const notificationReadSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(100) }).strict();
export const notificationClearReadSchema = z.object({}).strict();
export type NotificationDismissal = {ids: string[]};

export function codeNotification(run?: InfrastructureRun): CodeNotification | undefined {
  if (!run) return;
  if (run.status !== "ready" && run.status !== "failed" && run.status !== "interrupted") return;
  return { id: run.id, projectId: run.projectId, mode: run.mode, status: run.status, recheck: !!run.recheck, finishedAt: run.finishedAt || run.startedAt };
}

export function notificationTitle(n: CodeNotification) {
  return n.status === "ready" ? n.recheck ? "Code review complete" : "Your code is ready" : "Code generation needs attention";
}

export function codeResultHref(projectId: string, runId: string) {
  return `?project=${encodeURIComponent(projectId)}&codeRun=${encodeURIComponent(runId)}`;
}

/** An explicit link must never silently fall through to a different result. */
export function codeResultRun(runs: InfrastructureRun[], targetId?: string | null, selectedId?: string) {
  if (selectedId) return runs.find(r => r.id === selectedId);
  if (targetId) return runs.find(r => r.id === targetId);
  return runs.findLast(r => ["generating", "validating", "saving"].includes(r.status)) || runs.at(-1);
}
