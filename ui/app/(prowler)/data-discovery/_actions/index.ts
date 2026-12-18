"use server";
import { z } from "zod";

import {
  source,
  type Source,
} from "@/app/(prowler)/data-discovery/_lib/schema";
import { apiBaseUrl, getAuthHeaders } from "@/lib";

const base = apiBaseUrl + "/data-discovery";
export async function sources(asset?: string) {
  return fetchSources("", asset);
}

export async function exportSources() {
  return fetchSources("/export");
}

async function fetchSources(path: "" | "/export", asset?: string) {
  if (asset && !z.uuid().safeParse(asset).success) return null;
  const rows: Source[] = [];
  try {
    for (let page = 1; page <= 100; page++) {
      const response = await fetch(
        base +
          path +
          "?page[number]=" +
          page +
          "&page[size]=20" +
          (asset ? "&filter[resource]=" + asset : ""),
        {
          headers: await getAuthHeaders({ contentType: false }),
          cache: "no-store",
        },
      );
      if (!response.ok) return null;
      const json = await response.json();
      rows.push(...z.array(source).parse(json.data));
      if (!json.links?.next) return rows;
    }
  } catch {
    return null;
  }
  return null;
}
const start = z.strictObject({ key: z.uuid() });
const empty = z.strictObject({});
const scan = start.extend({
  detectors: z.array(z.uuid()).max(8).optional(),
  mode: z.enum(["full", "sample"]),
  rule: z.enum(["expected", "clarify", "prohibit"]),
  until: z.iso.datetime().optional(),
  hours: z.coerce.number().int().min(1).max(24),
  units: z.coerce.number().int().min(1).max(1000),
  bytes: z.number().int().min(1).max(1073741824),
  seconds: z.coerce.number().int().min(120).max(1200),
  frequency: z.coerce
    .number()
    .pipe(z.union([z.literal(0), z.literal(1), z.literal(24)])),
});
const edit = start.extend({ runtime: z.uuid(), previous: z.uuid() });
const forms = {
  validate: z.union([
    start,
    start.extend({ runtime: z.uuid(), confirm_probe: z.literal(true) }),
  ]),
  verify: start,
  pause: z.union([empty, edit]),
  posture: empty,
  cancel: empty,
  run: scan,
  schedule: scan.omit({ until: true }).extend({
    runtime: z.uuid(),
    previous: z.uuid().nullable(),
    confirm_schedule: z.literal(true),
    frequency: z.coerce.number().pipe(z.union([z.literal(1), z.literal(24)])),
  }),
  resume: edit.extend({ confirm_schedule: z.literal(true) }),
  review: z.strictObject({
    action: z.enum([
      "INVESTIGATING",
      "ASSIGN",
      "EXCEPTION",
      "FALSE_POSITIVE",
      "OPEN",
    ]),
    reason: z.string().trim().min(3).max(300),
    owner: z.string().trim().min(1).max(160).optional(),
    days: z.coerce.number().int().min(1).max(365).optional(),
  }),
};
export async function change(
  id: string,
  operation: keyof typeof forms,
  body: object,
  target?: string,
) {
  if (!Object.hasOwn(forms, operation) || !z.uuid().safeParse(id).success)
    return false;
  const parsed = forms[operation].safeParse(body);
  if (!parsed.success) return false;
  const nested = ["verify", "review", "cancel", "posture"].includes(operation);
  if (nested && !z.uuid().safeParse(target).success) return false;
  const path = nested
    ? (operation === "cancel" ? "runs/" : "findings/") + target + "/"
    : "";
  try {
    const response = await fetch([base, id, path + operation].join("/"), {
      method: "POST",
      headers: await getAuthHeaders({ contentType: true }),
      body: JSON.stringify({
        data: { type: "discovery-sources", attributes: parsed.data },
      }),
      cache: "no-store",
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function evidence(id: string, run: string, page: number) {
  if (
    !z.uuid().safeParse(id).success ||
    !z.uuid().safeParse(run).success ||
    !Number.isSafeInteger(page) ||
    page < 1
  )
    return null;
  try {
    const response = await fetch(
      [base, id, "runs", run, "units?page[size]=10&page[number]=" + page].join(
        "/",
      ),
      {
        headers: await getAuthHeaders({ contentType: false }),
        cache: "no-store",
      },
    );
    if (!response.ok) return null;
    const json = await response.json();
    const rows = z
      .array(
        z.object({
          id: z.uuid(),
          attributes: z.object({
            inserted_at: z.string(),
            result: z
              .object({
                locator: z.string(),
                version: z.string(),
                outcome: z.string(),
                bytes: z.number(),
                hits: z.array(
                  z.object({
                    offset: z.number(),
                    score: z.number(),
                    position: z.array(z.number()),
                    entity: z.string(),
                  }),
                ),
              })
              .passthrough(),
          }),
        }),
      )
      .parse(json.data);
    return { rows, next: !!json.links?.next };
  } catch {
    return null;
  }
}
