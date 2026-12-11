import {emptyAccountSecurity} from '../../shared/design-security';
const emptySecurity=emptyAccountSecurity();
import type { RecycleAction, RecycleEntry } from "../../shared/recycle-bin";
const emptyRecycleBin:RecycleEntry[]=[];
import type { PortfolioFolder } from "../../shared/portfolio";
import type { CustomService } from "../../shared/custom-services";
const emptyServices:CustomService[]=[];
const emptyFolders: PortfolioFolder[] = [];
import { useCallback, useSyncExternalStore } from "react";
import type { SetStateAction } from "react";
import { toast } from "sonner";
import type { Workspace } from "../../shared/cloud";
import type { Project } from "./demo";
import type {
  ArchitectureRun,
  ArchitectureStreamUpdate,
} from "../../shared/architecture";
export const cloudMode = import.meta.env?.VITE_DEPLOYMENT_MODE === "aws";
let identity:
  { owner: string; csrf: string; email: string; name: string } | undefined;
let state: Workspace | undefined, base: Workspace | undefined;
const listeners = new Set<() => void>(),
  extra = new Map<string, unknown>();
let timer: ReturnType<typeof setTimeout> | undefined,
  writing: Promise<void> = Promise.resolve(),
  dirty = false;
const emit = () => {
  for (const fn of listeners) fn();
};
export function currentIdentity() {
  return identity;
}
export async function authRequest(body?: object) {
  const r = await fetch("/api/auth", {
    method: body ? "POST" : "GET",
    credentials: "same-origin",
    headers: body
      ? {
          "Content-Type": "application/json",
          ...(identity ? { "x-ostya-csrf": identity.csrf } : {}),
        }
      : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r
    .json()
    .catch(() => ({
      error: "The account service is unavailable. Try again shortly.",
    }));
  if (!r.ok || data.error)
    throw Object.assign(new Error(data.error || "Sign in to continue."), {
      status: r.status,
    });
  if (data.owner) identity = data;
  return data;
}
export async function cloudFetch(path: string, init: RequestInit = {}) {
  if (init.method && init.method !== "GET" && path !== "/api/workspace")
    await flushCloud();
  const send = () =>
    fetch(path, {
      ...init,
      credentials: "same-origin",
      headers: {
        ...init.headers,
        ...(identity ? { "x-ostya-csrf": identity.csrf } : {}),
      },
    });
  let r = await send();
  if ((r.status === 401 || r.status === 403) && identity) {
    try {
      await authRequest();
      r = await send();
    } catch {
      try {
        sessionStorage.removeItem(`ostya.architecture-request.${identity.owner}`);
        sessionStorage.removeItem(`ostya.architecture-retries.${identity.owner}`);
        for (const k of Object.keys(sessionStorage)) if(k.startsWith(`ostya.layout-request.${identity.owner}.`)) sessionStorage.removeItem(k);
      } catch { /* Optional recovery identifiers only. */ }
      identity = undefined;
      state = undefined;
      base = undefined;
      extra.clear();
      window.dispatchEvent(new Event("ostya:session-ended"));
    }
  }
  return r;
}
export async function cloudApi<T>(
  path: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
  signal?: AbortSignal,
): Promise<T> {
  const r = await cloudFetch(path, {
    method,
    headers:
      body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const data = await r
    .json()
    .catch(() => ({ error: "The service is unavailable. Try again shortly." }));
  if (!r.ok || data.error)
    throw Object.assign(
      new Error(data.error || "The request could not complete. Try again."),
      { status: r.status },
    );
  return data;
}
export async function loadCloud() {
  state = base = await cloudApi<Workspace>("/api/workspace");
  emit();
  return state;
}
export async function changeCloudRecycleBin(action:RecycleAction) {
  await flushCloud();
  const saved=await cloudApi<Workspace>("/api/recycle-bin",{...action,expectedVersion:base!.version});
  state=base=saved;emit();
}
export function resetCloud() {
  if (identity)
    try {
      sessionStorage.removeItem(`ostya.architecture-request.${identity.owner}`);
      sessionStorage.removeItem(`ostya.architecture-retries.${identity.owner}`);
        for (const k of Object.keys(sessionStorage)) if(k.startsWith(`ostya.layout-request.${identity.owner}.`)) sessionStorage.removeItem(k);
    } catch {
      /* Optional recovery identifiers only. */
    }
  identity = undefined;
  state = undefined;
  base = undefined;
  extra.clear();
  clearTimeout(timer);
  dirty = false;
  emit();
}
const metadata = (projects: Project[]) =>
  projects.map(
    ({ id, name, description, provider, kind, architecturalProfileId, accountSecurityBaselineId, securityScope, costAssumptions, folderId }) => ({
      id,
      name,
      description,
      provider,
      ...(accountSecurityBaselineId!==undefined?{accountSecurityBaselineId}:{}),
      ...(securityScope?{securityScope}:{}),
      ...(kind ? { kind } : {}),
      ...(costAssumptions ? { costAssumptions } : {}),
      ...(folderId !== undefined ? { folderId } : {}),
      ...(architecturalProfileId !== undefined
        ? { architecturalProfileId }
        : {}),
    }),
  );
const mutable = (s: Workspace) => ({
  accountSecurity:s.accountSecurity||emptySecurity,
  customServices:s.customServices || emptyServices,
  folders: s.folders || emptyFolders,
  profile: s.profile,
  settings: s.settings,
  projects: metadata(s.projects),
});
async function save() {
  if (!state || !base || !dirty) return;
  dirty = false;
  const current = state,
    body = { expectedVersion: base.version, ...mutable(current) };
  if (JSON.stringify(mutable(current)) === JSON.stringify(mutable(base)))
    return;
  const r = await cloudFetch("/api/workspace", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok) {
    dirty = false;
    await loadCloud();
    throw new Error(
      data.error || "Your changes could not be saved. Try again.",
    );
  }
  base = data;
  if (state === current) state = data;
  else {
    state = { ...state!, version: data.version };
    dirty = true;
  }
  emit();
}
export function flushCloud(): Promise<void> {
  clearTimeout(timer);
  writing = writing
    .catch(() => {})
    .then(async () => {
      await save();
      if (dirty) await save();
    });
  return writing;
}
export function useCloudSaved<T>(key: string, fallback: () => T) {
  const read = useCallback(
    () =>
      key === "ostya.account-security.v1" ? state?.accountSecurity || emptySecurity :
      key === "ostya.recycle-bin.v1" ? state?.recycleBin || emptyRecycleBin :
      key === "ostya.custom-services.v1" ? state?.customServices || emptyServices :
      key === "ostya.folders.v1" ? state?.folders || emptyFolders :
      key === "ostya.projects.v1"
        ? state?.projects
        : key === "ostya.profile.v1"
          ? state?.profile
          : key === "ostya.architectural-profiles.v1"
            ? state?.settings
            : extra.get(key),
    [key],
  );
  if (
    ![
      "ostya.account-security.v1",
      "ostya.recycle-bin.v1",
      "ostya.custom-services.v1",
      "ostya.folders.v1",
      "ostya.projects.v1",
      "ostya.profile.v1",
      "ostya.architectural-profiles.v1",
    ].includes(key) &&
    !extra.has(key)
  )
    extra.set(key, fallback());
  const value = useSyncExternalStore(
    useCallback((fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    }, []),
    read,
  ) as T;
  const set = useCallback((next: SetStateAction<T>) => updateCloudSaved(key, next, read() as T), [key, read]);
  return [value, set] as const;
}
export function updateCloudSaved<T>(key: string, next: SetStateAction<T>, previous: T) {
  const value =
          typeof next === "function" ? (next as (v: T) => T)(previous) : next;
      if (key === "ostya.custom-services.v1") state = {...state!,customServices:value as CustomService[]};
      else if (key === "ostya.folders.v1") state = { ...state!, folders: value as PortfolioFolder[] };
      else if (key === "ostya.projects.v1")
        state = { ...state!, projects: value as Project[] };
      else if (key === "ostya.profile.v1")
        state = { ...state!, profile: value as Workspace["profile"] };
      else if(key === "ostya.account-security.v1")state={...state!,accountSecurity:value as Workspace["accountSecurity"]};
      else if (key === "ostya.architectural-profiles.v1")
        state = { ...state!, settings: value as Workspace["settings"] };
      else extra.set(key, value);
      if (
        [
          "ostya.account-security.v1",
          "ostya.custom-services.v1",
          "ostya.folders.v1",
          "ostya.projects.v1",
          "ostya.profile.v1",
          "ostya.architectural-profiles.v1",
        ].includes(key)
      ) {
        dirty = true;
        clearTimeout(timer);
        timer = setTimeout(
          () => void flushCloud().catch((e) => toast.error(e.message)),
          250,
        );
      }
      emit();
}

export async function watchCloudRun<T extends {state:string;stage:string;error?:string;preview?:{sequence:number;text:string}} = ArchitectureRun>(
  projectId: string,
  runId: string,
  signal: AbortSignal,
  onProgress: (
    update: Extract<ArchitectureStreamUpdate, { type: "progress" }>,
  ) => void,
  path = `/api/projects/${projectId}/architecture/${runId}`,
): Promise<T> {
  let socket: WebSocket | undefined,
    timer: ReturnType<typeof setTimeout> | undefined,
    closed = false;
  const close = () => {
    closed = true;
    socket?.close();
    clearTimeout(timer);
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    const connect = async () => {
      if (closed) return;
      try {
        const ticket = await cloudApi<{ ticket: string; url: string }>(
          "/api/realtime/ticket",
          {},
        );
        if (closed) return;
        socket = new WebSocket(
          `${ticket.url}?ticket=${encodeURIComponent(ticket.ticket)}`,
        );
        socket.onopen = () =>
          socket?.send(JSON.stringify({ action: "subscribe", runId }));
        socket.onmessage = (event) => {
          try {
            const value = JSON.parse(event.data);
            if (value.runId === runId && typeof value.text === "string")
              onProgress({
                type: "progress",
                runId,
                projectId,
                text: value.text || "",
                stage: value.stage,
                sequence: value.sequence,
              });
          } catch {
            /* Status polling also restores the ordered prefix. */
          }
        };
        socket.onclose = () => {
          if (!closed) timer = setTimeout(() => void connect(), 1000);
        };
        socket.onerror = () => socket?.close();
      } catch {
        if (!closed) timer = setTimeout(() => void connect(), 2000);
      }
    };
    void connect();
    let sequence = -1;
    while (!signal.aborted) {
      const response = await cloudFetch(
        path,
        { signal },
      );
      const run = await response.json() as T;
      if (!response.ok) throw Object.assign(
        new Error(run.error || "The response could not be loaded."),
        { status: response.status },
      );
      // A terminal run's error is part of its result, not an HTTP failure.
      // Return it so the caller can distinguish a fresh retry from reconnection.
      if (run.state !== "running" && run.state !== "queued") return run;
      if (run.preview && (run.preview.sequence || 0) > sequence) {
        sequence = run.preview.sequence;
        onProgress({
          type: "progress",
          runId,
          projectId,
          text: run.preview.text,
          stage: run.stage,
          sequence,
        });
      }
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => {
          signal.removeEventListener("abort", stop);
          resolve();
        }, 1000);
        const stop = () => {
          clearTimeout(t);
          reject(new DOMException("Stopped", "AbortError"));
        };
        signal.addEventListener("abort", stop, { once: true });
      });
    }
    throw new DOMException("Stopped", "AbortError");
  } finally {
    close();
    signal.removeEventListener("abort", close);
  }
}
export async function cloudReview(
  path: string,
  body: object,
  signal?: AbortSignal,
) {
  let value = await cloudApi<any>(path, body, "POST", signal);
  while (!value.items) {
    if (value.status === "failed" || value.status === "cancelled")
      throw new Error(value.error || "The review stopped.");
    if (value.review) return value.review;
    await new Promise<void>((resolve) => setTimeout(resolve, 1000));
    try {
      value = await cloudApi<any>(
        `${path}/${value.id}`,
        undefined,
        "GET",
        signal,
      );
    } catch (e) {
      if (signal?.aborted)
        void cloudApi(`${path}/${value.id}/cancel`, {}).catch(() => {});
      throw e;
    }
  }
  return value;
}
