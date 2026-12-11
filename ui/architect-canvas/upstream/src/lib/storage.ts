import { diagramDisplayStorageKey } from "./diagram-display.ts";
import {enterpriseContextSchema} from '../../shared/enterprise';
import { revisionCostAssumptionsSchema } from "../../shared/cost-estimate";
import { cloudMode, useCloudSaved } from "./cloud-client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { Profile, Project } from "./demo";
import { architectDesignSchema, validateArchitectProvider } from "../../shared/architecture";
import {securityPolicySchema,securityScopeSchema} from '../../shared/design-security';
import { architecturalProfileSchema } from "../../shared/architectural-profiles";
import {localProjectCommitted, localProjectTransaction} from "./local-project-lock";
import {readSaved, persistSaved, resumeSaved} from "./storage-recovery";
import type {StorageRecovery} from "./storage-recovery";
import { accountMapIdentitySchema, accountMapRevisionSchema } from "../../shared/account-maps";
const browserStore = { getItem: (key:string) => localStorage.getItem(key), setItem: (key:string,value:string) => localStorage.setItem(key,value) };
const validDesign = (value: unknown, provider: "AWS" | "Azure") => {
  if (value === undefined) return true;
  const result = architectDesignSchema.safeParse(value);
  if (!result.success) return false;
  try { validateArchitectProvider(result.data, provider); return true; } catch { return false; }
};

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;
export function validProjects(value: unknown): value is Project[] {
  return (
    Array.isArray(value) &&
    value.every(
      (p) =>
        object(p) &&
        typeof p.id === "string" &&
        typeof p.name === "string" &&
        typeof p.description === "string" &&
        (p.provider === "AWS" || p.provider === "Azure") &&
        (p.kind === undefined || p.kind === "architecture" || p.kind === "agent") &&
        (p.accountMap === undefined || (p.provider === "AWS" && p.kind !== "agent" && accountMapIdentitySchema.safeParse(p.accountMap).success)) &&
        typeof p.region === "string" &&
        (p.folderId === undefined || p.folderId === null || typeof p.folderId === "string") &&
        (p.costAssumptions === undefined || revisionCostAssumptionsSchema.safeParse(p.costAssumptions).success) &&
        (p.accountSecurityBaselineId===undefined||p.accountSecurityBaselineId===null||typeof p.accountSecurityBaselineId==="string")&&
        (p.securityScope===undefined||securityScopeSchema.safeParse(p.securityScope).success)&&
        (p.architecturalProfileId === undefined || p.architecturalProfileId === null || typeof p.architecturalProfileId === "string") &&
        Array.isArray(p.messages) &&
        p.messages.every(
          (m) =>
            object(m) &&
            typeof m.id === "string" &&
            typeof m.text === "string" &&
            ["user", "assistant"].includes(String(m.role)) &&
            (m.points === undefined ||
              (Array.isArray(m.points) &&
                m.points.every((point) => typeof point === "string"))),
        ) &&
        Array.isArray(p.revisions) &&
        p.revisions.length > 0 &&
        p.revisions.every(
          (r) =>
            object(r) &&
            typeof r.id === "string" &&
            typeof r.number === "number" &&
            typeof r.title === "string" &&
            typeof r.createdAt === "string" &&
            !Number.isNaN(Date.parse(r.createdAt)) &&
            object(r.architecture) &&
            (p.accountMap === undefined ? r.accountMap === undefined :
              r.architecture.design === undefined && accountMapRevisionSchema.safeParse(r.accountMap).success) &&
            (r.architecture.region === undefined || typeof r.architecture.region === "string") &&
            (r.architecture.enterprise===undefined||(p.provider==="AWS"&&p.kind!=="agent"&&enterpriseContextSchema.safeParse(r.architecture.enterprise).success))&&
            (r.architecture.securityPolicy===undefined||securityPolicySchema.safeParse(r.architecture.securityPolicy).success)&&
            (r.architecture.profile === undefined || r.architecture.profile === null || (architecturalProfileSchema.safeParse(r.architecture.profile).success && (r.architecture.profile as {provider: string}).provider === p.provider)) &&
            validDesign(r.architecture.design, p.provider as "AWS" | "Azure") &&
            ["cache", "multiZone", "firewall"].every(
              (key) =>
                typeof (r.architecture as Record<string, unknown>)[key] ===
                "boolean",
            ),
        ),
    )
  );
}
export function validProfile(value: unknown): value is Profile {
  return (
    object(value) &&
    typeof value.name === "string" &&
    typeof value.email === "string" &&
    typeof value.compact === "boolean" &&
    typeof value.notifications === "boolean"
  );
}
export function recoverProjects(value: unknown) {
  const entries: unknown[] = Array.isArray(value) ? value : [];
  // Keep entire histories together. Duplicate identities cannot safely be edited.
  const projects = entries.filter((p): p is Project => validProjects([p]) && entries.filter(q => object(q) && q.id === (p as Project).id).length === 1);
  return {value: projects, recovered: projects.length, quarantined: entries.length - projects.length};
}
type LocalWrite = { key: string; previous: string | null; bytes: string; adopt: () => void };
export async function commitLocalPortfolio(prepare: [() => LocalWrite, () => LocalWrite]) {
  await localProjectTransaction("ostya.projects.v1", () => {
    const writes = prepare.map(stage => stage());
    if (writes.some(write => localStorage.getItem(write.key) !== write.previous)) {
      throw new Error("Your portfolio changed in another tab. Reload before importing.");
    }
    const applied: LocalWrite[] = [];
    try {
      for (const write of writes) {
        localStorage.setItem(write.key, write.bytes);
        applied.push(write);
      }
    } catch (error) {
      for (const write of applied.reverse()) {
        if (write.previous === null) localStorage.removeItem(write.key);
        else localStorage.setItem(write.key, write.previous);
      }
      throw error;
    }
    writes.forEach(write => write.adopt());
  });
  window.dispatchEvent(new Event(localProjectCommitted));
}

export function useSaved<T>(
  key: string,
  fallback: () => T,
  validate: (value: unknown) => value is T,
  recover?: (value: unknown) => {value:T;recovered:number;quarantined:number},
) {
  // Deployment mode is fixed for the lifetime of this bundle.
  const remote = useCloudSaved(key, fallback);
  // Canvas appearance belongs to this browser. Hosted workspace records stay server-owned.
  const local = !cloudMode || key === diagramDisplayStorageKey;
  const warned = useRef(false);
  const [initialSession] = useState(() => !local ? null : readSaved(browserStore, key, fallback, validate, recover));
  const sessionRef = useRef(initialSession ? {...initialSession} : null);
  const [value, setValue] = useState<T>(() => initialSession?.value ?? fallback());
  const activeValue = useRef(value);
  useLayoutEffect(() => { activeValue.current = value; }, [value]);
  const [recovery, setRecovery] = useState<StorageRecovery | null>(initialSession?.recovery ?? null);
  const projectScoped=key==="ostya.projects.v1"||key==="ostya.recycle-bin.v1"||key==="ostya.folders.v1";
  useEffect(() => {
    const session = sessionRef.current;
    if (!local || !session || session.recovery) return;
    const persist=()=>{if (!session.recovery) persistSaved(browserStore,session,value);};
    const failed=()=>{
      session.recovery = {raw:session.raw,reason:"Browser storage is unavailable or changed in another tab. Saving is paused; download this session before reloading.", recovered:0,quarantined:0};
      setRecovery(session.recovery);
      if (!warned.current) {
        toast.error("Browser storage is unavailable. Changes will last for this session only.");
        warned.current = true;
      }
    };
    if (projectScoped) {
      void localProjectTransaction(key,()=>persist()).then(()=>{
        window.dispatchEvent(new Event(localProjectCommitted));
      },failed);
    } else {
      try { persist(); } catch { queueMicrotask(failed); }
    }
  }, [key, value, projectScoped, local]);
  const recoveryControls = recovery ? { ...recovery, session: JSON.stringify(value, null, 2), resume: () => {
    const session = sessionRef.current;
    if (!session) return;
    const restore=()=>resumeSaved(browserStore,session,value);
    const write=projectScoped?localProjectTransaction(key,restore):Promise.resolve().then(restore);
    void write.then(backup=>{
      if (projectScoped)window.dispatchEvent(new Event(localProjectCommitted));
      setRecovery(null);toast.success("Recovered workspace saved. Original backup: "+backup);
    },
      error=>toast.error((error as Error).message));
  } } : null;
  const stage = (expected: T, next: T): LocalWrite => {
    const session = sessionRef.current;
    if (!session || session.recovery) throw new Error("Review storage recovery before importing maps.");
    if (activeValue.current !== expected) throw new Error("Your portfolio changed while preparing the import. Try again.");
    const bytes = JSON.stringify(next);
    return { key, previous: session.raw, bytes, adopt: () => {
      session.raw = bytes;
      setValue(next);
    } };
  };
  return !local ? [remote[0], remote[1], null, stage] as const : [value, setValue, recoveryControls, stage] as const;
}
