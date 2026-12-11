import { architectDesignSchema } from "../../shared/architecture.ts";
import { resolveServiceIdentity } from "../../shared/service-identity.ts";
import {
  emptyEnterpriseCatalog,
  latestPublications,
} from "../../shared/enterprise.ts";
import type {
  EnterpriseCatalog,
  CapabilityPublication,
} from "../../shared/enterprise.ts";
/** A direct reference retains the exact reviewed definition and source identity.
 * The independent immutable publication repository retains the full source SVG
 * inputs after editable-project purge; it is never recursively copied. */
export function publicationReference(
  p: CapabilityPublication,
): CapabilityPublication {
  const source = architectDesignSchema.safeParse(p.source.design);
  const endpoints = source.success ? source.data.graph.nodes.flatMap(node => {
    const service = source.data.services.find(item => item.nodeId === node.id);
    if (!service || resolveServiceIdentity({ ...service, label: node.label,
      customService: source.data.customServiceBindings?.some(binding => binding.nodeId === node.id),
    }, "AWS").classification !== "cloud-service") return [];
    const topology = source.data.awsTopology;
    const home = topology?.placements.find(placement => placement.nodeId === node.id)?.boundaryId;
    let boundary = topology?.boundaries.find(item => item.id === home);
    while (boundary?.parentId && boundary.kind !== "region")
      boundary = topology?.boundaries.find(item => item.id === boundary?.parentId);
    return [{
      nodeId: node.id,
      label: node.label.slice(0, 120),
      role: service.role.slice(0, 120),
      region: boundary?.kind === "region" ? boundary.label.match(/\b[a-z]{2}(?:-[a-z]+)+-\d\b/)?.[0] ?? null : null,
    }];
  }) : undefined;
  return {
    ...structuredClone(p),
    ...(endpoints?.length ? { endpoints } : {}),
    source: { ...structuredClone(p.source), design: null },
  };
}
export function enterprisePage<T extends { catalog: EnterpriseCatalog }>(
  overview: T,
  query: { cursor?: string; version?: string } = {},
) {
  const catalog = overview.catalog,
    cursor = query.cursor === undefined ? 0 : Number(query.cursor);
  if (!Number.isSafeInteger(cursor) || cursor < 0)
    throw Object.assign(Error("Invalid enterprise page cursor."), {
      status: 400,
    });
  if (query.version !== undefined && Number(query.version) !== catalog.version)
    throw Object.assign(
      Error(
        "The enterprise inventory changed while loading. Refresh to load a consistent version.",
      ),
      { status: 409 },
    );
  const collections = {
    organisations: catalog.organisations,
    ous: catalog.ous,
    accounts: catalog.accounts,
    rules: catalog.rules,
    drafts: catalog.drafts,
    publications: latestPublicationsForAll(catalog).map((p) => ({
      ...publicationReference(p),
      source: {
        ...p.source,
        design: null,
        pricing: null,
        policy: null,
        profile: null,
      },
    })),
    imports: catalog.imports,
  };
  const rows = Object.entries(collections).flatMap(([collection, values]) =>
      values.map((value) => ({ collection, value })),
    ),
    page = { ...emptyEnterpriseCatalog(), version: catalog.version };
  let size = 0,
    index = cursor;
  for (; index < rows.length; index++) {
    const row = rows[index],
      bytes = Buffer.byteLength(JSON.stringify(row));
    if (size && size + bytes > 400000) break;
    (page[row.collection as keyof typeof collections] as unknown[]).push(
      row.value,
    );
    size += bytes;
  }
  return {
    ...overview,
    catalog: page,
    nextCursor: index < rows.length ? String(index) : null,
  };
}
function latestPublicationsForAll(c: EnterpriseCatalog) {
  return c.organisations.flatMap((o) => latestPublications(c, o.id));
}
