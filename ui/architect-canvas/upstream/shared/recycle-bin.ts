import { z } from "zod";
import type { Project } from "../src/lib/demo.ts";
import { checkedFolderName } from "./portfolio.ts";
import type { PortfolioFolder } from "./portfolio.ts";
export const RECYCLE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export type RecycleEntry = {
  id: string;
  kind: "folder" | "project";
  name: string;
  deletedAt: string;
  expiresAt: string;
  folder?: PortfolioFolder;
  projects: Project[];
  purging?: boolean;
};
export type RecycleRecord = Omit<RecycleEntry, "projects"> & {
  projectIds: string[];
};
export const recycleActionSchema = z
  .object({
    action: z.enum(["trash", "restore", "purge"]),
    kind: z.enum(["folder", "project"]),
    id: z.string().uuid(),
    expectedVersion: z.number().int().nonnegative().optional(),
    confirmation: z.literal("PURGE").optional(),
  })
  .strict()
  .superRefine((v, c) => {
    if (v.action === "purge" && v.confirmation !== "PURGE")
      c.addIssue({ code: "custom", message: "Confirm permanent deletion." });
  });
export type RecycleAction = z.infer<typeof recycleActionSchema>;
export type PortfolioState = {
  projects: Project[];
  folders: PortfolioFolder[];
  recycleBin: RecycleEntry[];
};
export const restorable = (
  e: Pick<RecycleEntry, "expiresAt" | "purging">,
  now = Date.now(),
) => !e.purging && Date.parse(e.expiresAt) > now;
export const recycleStamp = (now: number) => ({
  deletedAt: new Date(now).toISOString(),
  expiresAt: new Date(now + RECYCLE_RETENTION_MS).toISOString(),
});
export function recyclePortfolio(
  state: PortfolioState,
  raw: RecycleAction,
  now = Date.now(),
): PortfolioState {
  const a = recycleActionSchema.parse(raw),
    s = structuredClone(state);
  s.recycleBin = s.recycleBin.filter((e) => restorable(e, now));
  if (a.action === "trash") {
    const folder =
      a.kind === "folder" ? s.folders.find((f) => f.id === a.id) : undefined;
    const item =
      a.kind === "project" ? s.projects.find((p) => p.id === a.id) : folder;
    if (!item)
      throw new Error(
        "This item is no longer in your portfolio. Reload and try again.",
      );
    const projects = s.projects.filter((p) =>
      a.kind === "project" ? p.id === a.id : p.folderId === a.id,
    );
    s.projects = s.projects.filter((p) => !projects.some((t) => t.id === p.id));
    if (folder) s.folders = s.folders.filter((f) => f.id !== folder.id);
    s.recycleBin.push({
      id: a.id,
      kind: a.kind,
      name: item.name,
      ...recycleStamp(now),
      ...(folder ? { folder } : {}),
      projects,
    });
    return s;
  }
  // A design deleted with its folder can also be restored or purged individually.
  const entry =
    s.recycleBin.find((e) => e.id === a.id && e.kind === a.kind) ||
    s.recycleBin.find(
      (e) => a.kind === "project" && e.projects.some((p) => p.id === a.id),
    );
  if (!entry)
    throw new Error("This item has expired or has already been removed.");
  const whole = entry.kind === a.kind && entry.id === a.id;
  if (a.action === "restore") {
    if (whole && entry.folder) {
      const base = entry.folder.name;
      let name = base,
        n = 1;
      while (true) {
        try {
          name = checkedFolderName(name, s.folders);
          break;
        } catch {
          const suffix = ` (restored${n > 1 ? ` ${n}` : ""})`;
          name = base.slice(0, 64 - suffix.length) + suffix;
          n++;
        }
      }
      s.folders.push({ ...entry.folder, name });
    }
    const restoring = whole
      ? entry.projects
      : entry.projects.filter((p) => p.id === a.id);
    if (s.projects.length + restoring.length > 100)
      throw new Error(
        "Restore fewer designs; your portfolio can hold 100 designs.",
      );
    if (s.folders.length > 100)
      throw new Error("Remove a folder before restoring this one.");
    s.projects.push(
      ...restoring.map((p) => ({
        ...p,
        folderId: s.folders.some((f) => f.id === p.folderId)
          ? p.folderId
          : null,
      })),
    );
  }
  if (whole) s.recycleBin = s.recycleBin.filter((e) => e !== entry);
  else entry.projects = entry.projects.filter((p) => p.id !== a.id);
  return s;
}
export const validRecycleBin = (v: unknown): v is RecycleEntry[] =>
  Array.isArray(v) &&
  v.every(
    (e) =>
      e &&
      typeof e.id === "string" &&
      ["folder", "project"].includes(e.kind) &&
      typeof e.name === "string" &&
      Number.isFinite(Date.parse(e.deletedAt)) &&
      Number.isFinite(Date.parse(e.expiresAt)) &&
      Array.isArray(e.projects),
  );
