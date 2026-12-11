import { describe, expect, it } from "vitest";

import { buildCanvasLayout } from "./canvas-layout";
import { parseArchitectureEvidence } from "./evidence";
import sample from "./sample-v1.json";
import {
  evidenceView,
  suggestScanWorkloads,
  type WorkloadSelection,
} from "./workloads";

describe("deployed configuration canvas", () => {
  it("keeps parallel routes and their original evidence in a bounded workspace", () => {
    const snapshot = parseArchitectureEvidence(structuredClone(sample));
    const selection = suggestScanWorkloads(snapshot)[0];
    const catalog = new Map(snapshot.resources.map((node) => [node.id, node]));
    const result = buildCanvasLayout(evidenceView(selection), catalog);

    expect(result.resources).toHaveLength(2);
    expect(result.relationships.map(({ evidence }) => evidence)).toEqual(
      snapshot.relationships,
    );
    expect(result.relationships[0].points).not.toBe(
      result.relationships[1].points,
    );
    expect(result.boundaries.map(({ label }) => label)).toEqual(["eu-west-2"]);
    expect(result.width).toBeGreaterThan(350);
  });

  it("labels configured request paths and preserves the full route evidence", () => {
    const snapshot = parseArchitectureEvidence(structuredClone(sample));
    const [edge] = snapshot.relationships;
    const longPath = "/api/orders/{orderId}/additional-processing";
    const relationships: WorkloadSelection["relationships"] = [
      {
        ...edge,
        id: "static-origin",
        kind: "request",
        qualifier: "behavior/0/CustomerDistributionStaticOrigin",
        settings: { pattern: "/embed.html" },
      },
      {
        ...edge,
        id: "viewer-route",
        kind: "request",
        qualifier: "viewer/1/stage/named/live/GET/route/orders",
        settings: { method: "GET", path: "/api/orders" },
      },
      {
        ...edge,
        id: "integration",
        kind: "request",
        qualifier: "stage/named/live/POST/route/process",
        settings: { method: "POST", path: longPath },
      },
    ];
    const result = buildCanvasLayout(
      evidenceView({
        id: "http",
        label: "HTTP request paths",
        resources: snapshot.resources,
        relationships,
        partial: false,
      }),
      new Map(snapshot.resources.map((node) => [node.id, node])),
    );

    expect(result.relationships.map(({ caption }) => caption)).toEqual([
      "/embed.html",
      "GET /api/orders",
      `POST ${longPath}`,
    ]);
    expect(result.relationships.map(({ label }) => label)).toEqual([
      "/embed.html",
      "GET /api/orders",
      `POST ${longPath}`.slice(0, 29) + "…",
    ]);
    expect(result.relationships.map(({ evidence }) => evidence)).toEqual(
      relationships,
    );
    expect(new Set(result.relationships.map(({ points }) => points)).size).toBe(
      relationships.length,
    );
  });

  it("suggests explicit application membership without rewriting its paths", () => {
    const fixture = structuredClone(sample);
    const group = `application-${"a".repeat(64)}`;
    const snapshot = parseArchitectureEvidence({
      ...fixture,
      resources: fixture.resources.map((node) => ({
        ...node,
        workloadGroups: [group],
      })),
    });
    const views = suggestScanWorkloads(snapshot);
    expect(views).toHaveLength(1);
    expect(views[0].id).toBe(group);
    expect(views[0].label).toContain("Tagged application");
    expect(views[0].relationships).toEqual(snapshot.relationships);
  });

  it("separates Azure management membership from VNet placement", () => {
    const [from] = parseArchitectureEvidence(structuredClone(sample)).resources;
    const native =
      "/subscriptions/00000000-0000-4000-a000-000000000000/resourcegroups/";
    const group = {
      ...from,
      id: "management",
      nativeId: `${native}apps`,
      service: "arm",
      kind: "resource-group",
      region: "global",
    };
    const network = {
      ...from,
      id: "network",
      nativeId: `${native}network/providers/microsoft.network/virtualnetworks/shared`,
      service: "microsoft.network",
      kind: "vnet",
      region: "uksouth",
    };
    const app = {
      ...from,
      id: "app",
      nativeId: `${native}apps/providers/microsoft.web/sites/orders`,
      service: "microsoft.web",
      kind: "web-app",
      region: "uksouth",
      placement: { vnet: network.id, resourceGroup: group.id },
    };
    const resources = [app, network, group];
    const catalog = new Map(resources.map((node) => [node.id, node]));
    const result = buildCanvasLayout(
      {
        title: "Azure pilot fixture",
        direction: "LR",
        resources,
        relationships: [],
      },
      catalog,
    );
    expect(result.cloud).toBe("azure");
    expect(result.boundaries.map(({ label }) => label)).toEqual([
      "uksouth",
      "Azure resource groups",
      "VNet · shared",
    ]);
    expect(result.resources[0].resourceGroup?.id).toBe(group.id);
    expect(result.resources[0].icon?.source).toBe(
      "/architecture/azure/azure-app-service.svg",
    );
  });
});
