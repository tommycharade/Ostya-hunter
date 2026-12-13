import { describe, it, expect } from "vitest";

import {
  summarise,
  workloadMap,
  memberships,
  membershipState,
  revisionTimestamp,
} from "./workload-map";
import type { WorkloadNode, WorkloadView } from "./workload-map";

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
      nodes: [{ ...bucket, network }],
      edges: [],
    } as unknown as WorkloadView;
    const overview = workloadMap(view, [], bucket.key);
    const node = overview.resources[0];
    expect(node).toMatchObject({
      network,
      key: "79",
      security: "1 critical finding",
      suggested: true,
      data: "Email",
      coverage: "Sampled coverage",
    });
    expect(node).not.toHaveProperty("findings");
    expect(node).not.toHaveProperty("inspections");
    expect(workloadMap(view, [], bucket.key, "Security").resources[0]).toEqual({
      ...node,
      data: "",
      coverage: "",
    });
    expect(workloadMap(view, [], bucket.key, "Data").resources[0]).toEqual({
      ...node,
      security: "",
    });
    expect(overview.links).toEqual([]);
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
    const view = { nodes: items, edges: [] } as unknown as WorkloadView;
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
