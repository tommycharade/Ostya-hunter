import { describe, expect, it } from "vitest";

import type { DesignRevision } from "@/actions/architecture/designs";

import { canvasServiceLabels, nativeCanvasPayload } from "./native-canvas";

const source = {
  scanId: "scan",
  snapshotId: "snapshot",
  sourceDigest: "frozen-evidence",
};

function savedRevision(): DesignRevision {
  return {
    id: "revision",
    number: 2,
    digest: "frozen-design",
    inserted_at: "2026-12-11T14:00:00.000Z",
    payload: {
      name: "Orders",
      goal: "Review order processing",
      messages: [],
      profile: { mode: "opt-out" },
      graph: {
        cloud: "aws",
        accountId: "123456789012",
        questions: [],
        confirmations: [],
        resources: [
          {
            id: "queue",
            state: "observed",
            details: {},
            source: {
              id: "queue",
              nativeId: "orders",
              accountId: "123456789012",
              region: "eu-west-1",
              service: "sqs",
              kind: "queue",
              evidence: ["read-1"],
            },
          },
          {
            id: "fn",
            state: "observed",
            details: {},
            source: {
              id: "fn",
              nativeId: "process",
              accountId: "123456789012",
              region: "eu-west-1",
              service: "lambda",
              kind: "function",
              evidence: [],
            },
          },
        ],
        relationships: [
          {
            id: "link",
            state: "observed",
            source: {
              id: "link",
              source: "queue",
              target: "fn",
              kind: "event",
              qualifier: "event-source-mapping",
              settings: { state: "disabled" },
              evidence: [],
            },
          },
        ],
      },
    },
  };
}

describe("native Architect projection", () => {
  it("keeps the saved digest and scan bindings and displays a disabled edge as an operational link", () => {
    const revision = savedRevision();
    const original = structuredClone(revision);
    const payload = nativeCanvasPayload("design", revision, true, source, {
      "read-1": "ListQueues · eu-west-1 · runtime",
    });

    expect(payload).toMatchObject({
      historical: true,
      createdAt: revision.inserted_at,
      source: {
        ...source,
        revisionId: revision.id,
        revisionDigest: revision.digest,
      },
      design: {
        graph: {
          nodes: [{ icon: "sqs" }, { icon: "lambda" }],
          edges: [expect.anything()],
        },
        services: [
          { description: expect.stringContaining("ListQueues") },
          expect.anything(),
        ],
        awsTopology: {
          supportingEdges: [0],
          presentation: { flows: [] },
          placements: [{ status: "observed" }, { status: "observed" }],
        },
      },
    });
    expect(revision).toEqual(original);
  });

  it("uses the original Azure icons and groups for Prowler Resource Manager identifiers", () => {
    const revision = savedRevision();
    const { graph } = revision.payload;
    graph.cloud = "azure";
    const [sourceNode, targetNode] = graph.resources.map((item) => item.source);
    sourceNode.service = "microsoft.web";
    sourceNode.kind = "function-app";
    sourceNode.placement = { resourceGroup: "fulfilment" };
    targetNode.service = "microsoft.storage";
    targetNode.kind = "storage-account";
    targetNode.placement = { resourceGroup: "fulfilment" };

    expect(
      nativeCanvasPayload("design", revision, false, source, {}),
    ).toMatchObject({
      provider: "Azure",
      design: {
        graph: {
          groups: [{ label: "fulfilment" }],
          nodes: [{ icon: "azure-functions" }, { icon: "azure-storage" }],
        },
      },
    });
    expect(Object.values(canvasServiceLabels(graph))).toEqual([
      "orders",
      "process",
    ]);
  });

  it("labels only proposed resources as proposed in the canvas", () => {
    const revision = savedRevision();
    revision.payload.graph.resources[1].state = "proposed";

    expect(
      nativeCanvasPayload("design", revision, false, source, {}),
    ).toMatchObject({
      design: {
        graph: {
          nodes: [{ label: "orders" }, { label: "process (proposed)" }],
        },
        awsTopology: {
          placements: [{ status: "observed" }, { status: "proposed" }],
        },
      },
    });
  });

  it("leaves an unsupported sparse revision available without inventing a path", () => {
    const revision = savedRevision();
    revision.payload.graph.relationships = [];
    expect(
      nativeCanvasPayload("design", revision, false, source, {}),
    ).toBeNull();
  });
});
