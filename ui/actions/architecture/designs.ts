"use server";

import { z } from "zod";

import { apiBaseUrl, getAuthHeaders } from "@/lib";
import {
  type ArchitectureEvidenceV1,
  isRelationshipSettings,
} from "@/lib/architecture/evidence";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const graph = z.object({
  cloud: z.enum(["aws", "azure"]),
  accountId: z.string(),
  resources: z.array(
    z.object({
      id: z.string(),
      state: z.enum(["observed", "proposed"]),
      source: z.object({
        id: z.string(),
        accountId: z.string(),
        nativeId: z.string(),
        service: z.string(),
        kind: z.string(),
        region: z.string(),
        evidence: z.array(z.string()),
        tracingMode: z.enum(["active", "pass-through"]).optional(),
        placement: z
          .object({
            vpc: z.string().optional(),
            vnet: z.string().optional(),
            resourceGroup: z.string().optional(),
            subnet: z.string().optional(),
            subnets: z.array(z.string()).optional(),
            zone: z.string().optional(),
          })
          .optional(),
      }),
      details: z.record(
        z.string(),
        z.object({
          value: z.string(),
          state: z.string(),
          authorId: z.string(),
        }),
      ),
    }),
  ),
  relationships: z.array(
    z.object({
      id: z.string(),
      state: z.enum(["observed", "proposed"]),
      source: z.object({
        id: z.string(),
        source: z.string(),
        target: z.string(),
        qualifier: z.string(),
        settings: z
          .custom<
            NonNullable<
              ArchitectureEvidenceV1["relationships"][number]["settings"]
            >
          >(isRelationshipSettings)
          .optional(),
        evidence: z.array(z.string()),
        kind: z.enum([
          "request",
          "event",
          "failure",
          "placement",
          "configuration",
          "observed",
        ]),
      }),
    }),
  ),
  questions: z.array(z.object({ reason: z.string() })),
  decisions: z
    .array(
      z.object({
        detail: z.string(),
        resourceId: z.string().optional(),
        relationshipId: z.string().optional(),
      }),
    )
    .optional(),
  confirmations: z.array(
    z.object({
      resourceId: z.string(),
      behavior: z.string(),
      authorId: z.string(),
      recordedAt: z.string(),
      evidence: z.array(z.string()),
    }),
  ),
});
const revision = z.object({
  id: z.string().regex(uuid),
  number: z.number().int(),
  digest: z.string(),
  inserted_at: z.iso.datetime({ offset: true }),
  payload: z.object({
    name: z.string(),
    goal: z.string(),
    graph,
    profile: z.object({
      mode: z.string(),
      settings: z
        .object({
          id: z.string(),
          name: z.string(),
          region: z.string(),
          compute: z.string(),
          version: z.number(),
          principles: z.array(z.string()),
        })
        .optional(),
    }),
    profileChoice: z.string().optional(),
    profileReview: z
      .object({
        findings: z.array(
          z.object({
            status: z.string(),
            rule: z.string(),
            detail: z.string(),
            resourceId: z.string().optional(),
            principle: z.string().optional(),
          }),
        ),
      })
      .optional(),
    messages: z.array(z.object({ role: z.string(), text: z.string() })),
  }),
});
const design = z.object({
  id: z.string().regex(uuid),
  type: z.literal("architecture-designs"),
  attributes: z.object({
    source_scan_id: z.string().regex(uuid),
    source_snapshot_id: z.string().regex(uuid),
    source_view_id: z.string().regex(uuid),
    source_digest: z.string(),
    updated_at: z.string(),
    current_revision: revision,
  }),
});

export type DesignRevision = z.infer<typeof revision>;

async function api(path: string, data?: object) {
  return fetch(`${apiBaseUrl}/${path}`, {
    headers: await getAuthHeaders({ contentType: Boolean(data) }),
    cache: "no-store",
    ...(data ? { method: "POST", body: JSON.stringify({ data }) } : {}),
  });
}

export async function createEditableDesign(input: {
  scan: string;
  snapshot: string;
  sourceView?: string;
  resources: string[];
  relationships: string[];
  name: string;
  goal: string;
}) {
  if (!uuid.test(input.scan) || !uuid.test(input.snapshot)) return null;
  try {
    const response = await api(`scans/${input.scan}/architecture-designs`, {
      type: "architecture-designs",
      attributes: {
        snapshot_id: input.snapshot,
        source_view_id: input.sourceView,
        resource_ids: input.resources,
        relationship_ids: input.relationships,
        name: input.name,
        goal: input.goal,
      },
    });
    if (!response.ok) return null;
    const { data } = await response.json();
    const parsed = design.safeParse(data);
    return parsed.success ? parsed.data.id : null;
  } catch {
    return null;
  }
}

export async function getEditableDesign(designId: string) {
  if (!uuid.test(designId)) return null;
  try {
    const response = await api(`architecture-designs/${designId}`);
    if (!response.ok) return null;
    const { data } = await response.json();
    const parsed = design.safeParse(data);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function listEditableDesigns(page: number) {
  if (!Number.isSafeInteger(page) || page < 1) return null;
  try {
    const query = new URLSearchParams({
      "page[number]": String(page),
      "page[size]": "20",
    });
    const response = await api(`architecture-designs?${query}`);
    if (!response.ok) return null;
    const payload = z
      .object({
        data: z.array(design),
        links: z.object({ next: z.string().nullable().optional() }).optional(),
      })
      .safeParse(await response.json());
    return payload.success
      ? { designs: payload.data.data, more: Boolean(payload.data.links?.next) }
      : null;
  } catch {
    return null;
  }
}

export async function getDesignRevision(designId: string, revisionId: string) {
  if (!uuid.test(designId) || !uuid.test(revisionId)) return null;
  try {
    const response = await api(
      `architecture-designs/${designId}/revisions/${revisionId}`,
    );
    if (!response.ok) return null;
    const { data } = await response.json();
    const parsed = revision.safeParse({ ...data?.attributes, id: data?.id });
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function getDesignHistory(designId: string) {
  if (!uuid.test(designId)) return [];
  try {
    const response = await api(`architecture-designs/${designId}/revisions`);
    if (!response.ok) return [];
    const { data } = await response.json();
    const history = z
      .array(
        z.object({
          id: z.string().regex(uuid),
          attributes: z.object({ number: z.number().int() }),
        }),
      )
      .safeParse(data);
    return history.success ? history.data : [];
  } catch {
    return [];
  }
}

export async function saveDesignRevision(input: {
  design: string;
  base: string;
  request: string;
  resource: string;
  operation: "detail" | "confirm" | "profile";
  field: string;
  value: string;
  profile: string;
}) {
  if (!uuid.test(input.design) || !uuid.test(input.base)) return "failed";
  try {
    const response = await api(
      `architecture-designs/${input.design}/revisions`,
      {
        type: "architecture-design-revisions",
        attributes: {
          base_revision: input.base,
          request: input.request,
          profile_choice: input.profile,
          changes:
            input.operation === "profile"
              ? []
              : [
                  {
                    operation: input.operation,
                    resourceId: input.resource,
                    ...(input.operation === "detail"
                      ? { field: input.field }
                      : {}),
                    value: input.value,
                  },
                ],
        },
      },
    );
    if (response.status === 409) return "conflict";
    return response.ok ? "saved" : "failed";
  } catch {
    return "failed";
  }
}
