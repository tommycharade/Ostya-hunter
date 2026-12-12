import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import {
  type DesignRevision,
  getDesignHistory,
  getEditableDesign,
} from "@/actions/architecture/designs";
import { getScanArchitectureEvidence } from "@/actions/architecture/evidence";
import type { CanvasPayload } from "@/architect-canvas/protocol";
import { parseArchitectureEvidence } from "@/lib/architecture/evidence";
import sample from "@/lib/architecture/sample-v1.json";

import EditableArchitecturePage from "./page";

vi.mock("@/actions/architecture/designs", () => ({
  getEditableDesign: vi.fn(),
  getDesignHistory: vi.fn().mockResolvedValue([]),
  getDesignRevision: vi.fn(),
}));
vi.mock("@/actions/architecture/evidence", () => ({
  getScanArchitectureEvidence: vi.fn(),
}));
vi.mock("@/actions/architecture/design-runs", () => ({
  readDesignRun: vi.fn(),
}));
vi.mock("@/actions/architecture/threat-reviews", () => ({
  threatAvailability: vi
    .fn()
    .mockResolvedValue({ available: false, canStart: false }),
}));
vi.mock("@/actions/architecture/profiles", () => ({
  listArchitectureProfiles: vi.fn().mockResolvedValue([]),
}));
const received = vi.fn<(payload: CanvasPayload) => void>();
vi.mock("@/components/architecture/native-architect-canvas", () => ({
  NativeArchitectCanvas: ({ payload }: { payload: CanvasPayload }) => {
    received(payload);
    return <div aria-label="Ostya Architect canvas" />;
  },
}));
vi.mock("@/components/architecture/design-chat-form", () => ({
  DesignChatForm: () => null,
}));
vi.mock("@/components/architecture/edit-design-form", () => ({
  EditDesignForm: () => null,
}));
vi.mock("@/components/shadcn/content-layout", () => ({
  ContentLayout: ({ children }: { children: ReactNode }) => children,
}));

const evidence = parseArchitectureEvidence(structuredClone(sample));
const scan = evidence.source.scanId;
const version = evidence.source.connectionId;
const digest = "a".repeat(64);
const designId = "00000000-0000-4000-a000-000000000003";
const sourceEdge = evidence.relationships[0];
const edges: DesignRevision["payload"]["graph"]["relationships"] = [
  {
    id: "request",
    state: "observed",
    source: {
      ...sourceEdge,
      id: "request",
      kind: "request",
      qualifier: "stage/named/live/GET/route/orders",
      settings: { method: "GET", path: "/orders" },
    },
  },
  {
    id: "standby",
    state: "observed",
    source: {
      ...sourceEdge,
      id: "standby",
      kind: "request",
      qualifier: "listener/example/rule/default/forward/1",
      settings: { weight: 0 },
    },
  },
  {
    id: "disabled",
    state: "observed",
    source: {
      ...sourceEdge,
      id: "disabled",
      kind: "event",
      qualifier: "mapping/example",
      settings: { state: "disabled" },
    },
  },
  {
    id: "proposal",
    state: "proposed",
    source: {
      ...sourceEdge,
      id: "proposal",
      kind: "event",
      qualifier: "proposed delivery",
      evidence: [],
    },
  },
];

async function renderDesign(
  snapshot: Awaited<ReturnType<typeof getScanArchitectureEvidence>>,
) {
  vi.mocked(getDesignHistory).mockResolvedValue([]);
  vi.mocked(getEditableDesign).mockResolvedValue({
    id: designId,
    type: "architecture-designs",
    attributes: {
      source_scan_id: scan,
      source_snapshot_id: version,
      source_view_id: version,
      source_digest: digest,
      updated_at: "2026-12-11T00:00:00Z",
      current_revision: {
        id: version,
        number: 1,
        digest,
        inserted_at: "2026-12-11T00:00:00Z",
        payload: {
          name: "Order workload",
          goal: "Review saved routes",
          graph: {
            cloud: "aws",
            accountId: evidence.source.accountId,
            resources: evidence.resources.map((source) => ({
              id: source.id,
              state: "observed",
              source,
              details: {},
            })),
            relationships: edges,
            questions: [],
            confirmations: [],
          },
          profile: { mode: "opt-out" },
          messages: [],
        },
      },
    },
  });
  vi.mocked(getScanArchitectureEvidence).mockResolvedValue(snapshot);
  render(
    await EditableArchitecturePage({
      params: Promise.resolve({ designId }),
      searchParams: Promise.resolve({}),
    }),
  );
}

describe("editable design routes", () => {
  it("distinguishes active, inactive and proposed paths and resolves their pinned evidence", async () => {
    await renderDesign({ id: version, digest, evidence });

    expect(received).toHaveBeenCalledWith(
      expect.objectContaining({
        source: {
          scanId: scan,
          snapshotId: version,
          sourceDigest: digest,
          revisionId: version,
          revisionDigest: digest,
        },
        design: expect.objectContaining({
          awsTopology: expect.objectContaining({ supportingEdges: [1, 2] }),
          graph: expect.objectContaining({
            edges: [
              expect.objectContaining({ label: "GET /orders" }),
              expect.objectContaining({ label: "Zero-weight target group" }),
              expect.anything(),
              expect.objectContaining({
                label: "Proposed · proposed delivery",
              }),
            ],
          }),
        }),
      }),
    );
    expect(getScanArchitectureEvidence).toHaveBeenCalledWith(scan, version);
    expect(
      screen.getByRole("link", { name: "Open source evidence" }),
    ).toHaveAttribute("href", `/scans/${scan}/architecture?version=${version}`);
    expect(
      screen.getAllByText("ListQueues · eu-west-2 · provider").length,
    ).toBeGreaterThan(0);
  });

  it.each([
    { case: "the source is unavailable", snapshot: null },
    {
      case: "the available source digest differs",
      snapshot: { id: version, digest: "b".repeat(64), evidence },
    },
  ])("retains saved references when $case", async ({ snapshot }) => {
    await renderDesign(snapshot);

    expect(screen.getAllByText("queue-evidence").length).toBeGreaterThan(0);
    expect(screen.queryByText("ListQueues · eu-west-2 · provider")).toBeNull();
    expect(
      screen.getByRole("link", { name: "Open source evidence" }),
    ).toHaveAttribute("href", `/scans/${scan}/architecture?version=${version}`);
  });
});
