import { describe, it, expect } from "vitest";

import { workloadBoundary } from "@/architect-canvas/protocol";

import {
  summarise,
  workloadMap,
  memberships,
  membershipState,
  revisionTimestamp,
} from "./workload-map";
import type { WorkloadNode, WorkloadView } from "./workload-map";

it("labels a declared Vercel to Supabase connection without AWS boundaries", () => {
  expect(workloadBoundary("supabase", "Shop")).toBe("Supabase · Shop");
  expect(workloadBoundary("vercel", "Engineering")).toBe(
    "Vercel · Engineering",
  );
  expect(workloadBoundary("s3", "App")).toBe("AWS account App");
});

function nodes(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    key: String(i),
    account: i < 40 ? "Web" : "Data",
    service: "s3",
    resource: null,
    at: "",
    scan: "",
    review: null,
    assessed: null,
    name: "Reports " + i,
    kind: "bucket",
    region: "eu-west-2",
    membership: i === 79 ? "suggested" : "confirmed",
    data: true,
    other: [],
    securityGap: false,
    inspections:
      i === 79
        ? [
            {
              categories: ["Email"],
              coverage: "SAMPLED",
              source: "",
              run: "",
              state: "COMPLETED",
              at: "",
              label: "",
              selection: "",
              previous: false,
              stale: false,
              selected: 1,
            },
          ]
        : [],
    findings:
      i === 79
        ? [
            {
              id: "",
              title: "",
              check: "",
              at: "",
              key: "unique",
              severity: "critical",
              muted: false,
            },
          ]
        : [],
  })) as WorkloadNode[];
}

describe("deployed workload", () => {
  it("distinguishes retained scans published within the same minute", () => {
    const first = revisionTimestamp("2026-12-13T17:48:21.042101+00:00");
    const next = revisionTimestamp("2026-12-13T17:48:21.042192+00:00");
    expect(first).not.toBe(next);
    expect(first).toBe("2026-12-13 17:48:21.042101 UTC");
    expect(revisionTimestamp("2026-12-13T18:48:22+01:00")).toBe(
      "2026-12-13 17:48:22 UTC",
    );
  });
  it("retains findings and coverage beyond the planner selection", () => {
    const all = nodes(80);
    const view = { nodes: all, edges: [] } as unknown as WorkloadView;
    const map = workloadMap(view, [], null);
    expect(map.nodes).toHaveLength(2);
    expect(map.nodes.flatMap((n) => n.members)).toHaveLength(80);
    expect(summarise(map.nodes[1].members)).toMatchObject({
      confirmed: 0,
      suggested: 1,
      highest: "critical",
      categories: ["Email"],
      gaps: 40,
    });
    const open = workloadMap(view, [], "79");
    expect(open.nodes.some((n) => n.key === "79")).toBe(true);
    expect(open.nodes.flatMap((n) => n.members)).toHaveLength(80);
  });
  it("bounds expansion and can focus a member deep in a large service", () => {
    const all = nodes(400);
    const view = { nodes: all, edges: [] } as unknown as WorkloadView;
    const open = workloadMap(view, ["group:Data:s3"], "384");
    expect(open.nodes.length).toBeLessThan(55);
    expect(open.nodes.some((n) => n.key === "384")).toBe(true);
    expect(open.nodes.flatMap((n) => n.members)).toHaveLength(400);
  });
  it("marks a shared resource and names the service on collapsed groups", () => {
    // Given a bucket confirmed in another workload
    const all = nodes(80);
    all[0].other = [
      {
        status: "confirmed",
        app: "shared",
        key: "env",
        name: "Shared",
        title: "Production",
      },
    ];
    const view = { nodes: all, edges: [] } as unknown as WorkloadView;

    // When the user expands the group
    const collapsed = workloadMap(view, [], null).resources[0];
    const expanded = workloadMap(view, [], "0").resources[0];

    // Then the group stays identifiable and the resource keeps its shared marker
    expect(collapsed.name).toBe("S3 · 40 resources");
    expect(expanded).toMatchObject({ name: "Reports 0", shared: true });
  });
  it("counts a shared finding once, preferring confirmed members", () => {
    const all = nodes(80);
    all[0].findings = all[79].findings;
    expect(summarise(all)).toMatchObject({ confirmed: 1, suggested: 0 });
  });
  it("keeps inspector details out of the frame and switches signals without changing the graph", () => {
    const bucket = nodes(80)[79];
    const network = {
      vpc: "vpc-a",
      subnets: [{ name: "subnet-b", zone: "eu-west-2a" }],
    };
    const view = {
      discoveryRead: true,
      nodes: [{ ...bucket, network }],
      edges: [],
    } as unknown as WorkloadView;
    const overview = workloadMap(view, [], bucket.key);
    const node = overview.resources[0];
    expect(node).toMatchObject({
      network,
      key: "79",
      badge: { count: 1, severity: "critical", incomplete: false },
      security: "1 critical finding",
      suggested: true,
      hasMatches: true,
      data: "Email",
      coverage: "Sampled coverage",
    });
    expect(node).not.toHaveProperty("findings");
    expect(node).not.toHaveProperty("inspections");
    expect(workloadMap(view, [], bucket.key, "Security").resources[0]).toEqual({
      ...node,
      hasMatches: false,
      data: "",
      coverage: "",
    });
    expect(workloadMap(view, [], bucket.key, "Data").resources[0]).toEqual({
      ...node,
      badge: undefined,
      security: "",
    });
    expect(overview.links).toEqual([]);
  });
  it.each([false, undefined])(
    "hides Discovery indicators without read access (%s)",
    (discoveryRead) => {
      const bucket = nodes(80)[79];
      const view = {
        discoveryRead,
        nodes: [bucket],
        edges: [],
      } as unknown as WorkloadView;
      for (const mode of ["Overview", "Data"]) {
        expect(
          workloadMap(view, [], bucket.key, mode).resources[0],
        ).toMatchObject({
          security: "1 critical finding",
          hasMatches: false,
          data: "",
          coverage: "",
        });
      }
    },
  );
  it("separates missing checks from open findings and excludes muted and duplicate findings", () => {
    // Given a partially checked bucket with one open finding
    const bucket = nodes(80)[79];
    bucket.securityGap = true;
    const finding = { ...bucket.findings[0], severity: "medium" };
    bucket.findings = [
      finding,
      finding,
      { ...bucket.findings[0], key: "muted", muted: true },
    ];
    const view = { nodes: [bucket], edges: [] } as unknown as WorkloadView;

    // When the overview is built
    const resource = workloadMap(view, [], null).resources[0];

    // Then both the count and the gap are available to assistive technology
    expect(resource.badge).toEqual({
      count: 1,
      severity: "medium",
      incomplete: true,
    });
    expect(resource.security).toBe("1 medium finding · Checks incomplete");
    bucket.findings = [];
    expect(workloadMap(view, [], null).resources[0].badge).toMatchObject({
      count: 0,
      incomplete: true,
    });
    bucket.securityGap = false;
    expect(workloadMap(view, [], null).resources[0].badge).toBeUndefined();
  });
  it("distinguishes unknown contents, full inspection without matches and stale matches", () => {
    // Given three different levels of evidence
    const all = nodes(80);
    const run = all[79].inspections[0];
    all[1].inspections = [{ ...run, coverage: "FULL", categories: [] }];
    all[2].inspections = [{ ...run, coverage: "FULL", stale: true }];
    const view = {
      discoveryRead: true,
      nodes: all.slice(0, 3),
      edges: [],
    } as unknown as WorkloadView;

    // When only data is shown
    const resources = workloadMap(view, [], null, "Data").resources;

    // Then incomplete scope remains visible even when matches exist
    expect(resources).toMatchObject([
      {
        hasMatches: false,
        data: "Data not scanned",
        coverage: "Contents unknown",
      },
      { hasMatches: false, data: "No matches in scope", coverage: "" },
      { hasMatches: true, data: "Email", coverage: "Incomplete or stale" },
    ]);
  });
  it("retains Architect ordering and link captions while dropping links to hidden nodes", () => {
    const pair = nodes(2);
    pair[1].account = "Other";
    const view = {
      nodes: pair,
      edges: [
        { source: "0", target: "1", kind: "request", label: "origin" },
        { source: "0", target: "hidden", kind: "event", label: "private" },
      ],
      layout: { order: ["1", "0"], labels: { "0/1/request": "Read object" } },
    } as unknown as WorkloadView;
    const map = workloadMap(view, [], null);
    expect(map.resources.map((n) => n.key)).toEqual(["1", "0"]);
    expect(map.links).toEqual([
      { source: "0", target: "1", kind: "request", label: "Read object" },
    ]);
  });
  it("does not assign a mixed service group to an individual resource's network", () => {
    const items = nodes(80);
    items[0].network = { vpc: "vpc-a" };
    items[0].region = "us-east-1";
    const view = {
      discoveryRead: true,
      nodes: items,
      edges: [],
    } as unknown as WorkloadView;
    const map = workloadMap(view, [], null);
    expect(map.resources[0].region).toBe("");
    expect(map.resources[0].network).toBeUndefined();
    expect(map.resources[1]).toMatchObject({
      data: "Email",
      security: "1 suggested · critical",
      coverage: "40 coverage gaps",
    });
    expect(workloadMap(view, [], "0").resources[0].network).toEqual(
      items[0].network,
    );
  });
  it("places a confirmed destination before an alternative", () => {
    const entry = (match: string) => ({
      id: match,
      name: match,
      environments: [{ key: match, match }],
    });
    expect(
      memberships([entry("suggested"), entry("confirmed")] as Parameters<
        typeof memberships
      >[0]).map((m) => m.id),
    ).toEqual(["confirmed", "suggested"]);
    expect(membershipState(0)).toBe("unavailable");
    expect(membershipState(1)).toBe("open");
    expect(membershipState(2)).toBe("choose");
  });
});
