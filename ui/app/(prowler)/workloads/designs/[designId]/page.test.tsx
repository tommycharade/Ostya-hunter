import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import {
  type DesignRevision,
  getDesignHistory,
  getEditableDesign,
} from "@/actions/architecture/designs";
import { getScanArchitectureEvidence } from "@/actions/architecture/evidence";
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
vi.mock("@/actions/architecture/profiles", () => ({
  listArchitectureProfiles: vi.fn().mockResolvedValue([]),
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

    const active = screen.getByRole("button", { name: "Inspect GET /orders" });
    const standby = screen.getByRole("button", {
      name: "Inspect Zero-weight target group",
    });
    const disabled = screen.getByRole("button", {
      name: "Inspect mapping/example",
    });
    const proposal = screen.getByRole("button", {
      name: "Inspect proposed delivery",
    });

    expect(active.querySelector("polyline[marker-end]")).not.toHaveAttribute(
      "stroke-dasharray",
    );
    for (const edge of [standby, disabled, proposal]) {
      expect(edge.querySelector("polyline[marker-end]")).toHaveAttribute(
        "stroke-dasharray",
        "5 4",
      );
    }
    expect(standby.querySelector("text")).toBeNull();
    expect(disabled.querySelector("text")).toBeNull();

    fireEvent.keyDown(active, { key: "Enter" });
    expect(
      within(screen.getByRole("list", { name: "Source evidence" })).getByText(
        "ListQueues · eu-west-2 · provider",
      ),
    ).toBeVisible();
    expect(getScanArchitectureEvidence).toHaveBeenCalledWith(scan, version);

    fireEvent.keyDown(proposal, { key: "Enter" });
    expect(
      screen.getByText("Proposed relationship", { exact: true }),
    ).toBeVisible();
    expect(screen.queryByRole("list", { name: "Source evidence" })).toBeNull();
  });

  it.each([
    { case: "the source is unavailable", snapshot: null },
    {
      case: "the available source digest differs",
      snapshot: { id: version, digest: "b".repeat(64), evidence },
    },
  ])("retains saved references when $case", async ({ snapshot }) => {
    await renderDesign(snapshot);

    fireEvent.keyDown(
      screen.getByRole("button", { name: "Inspect GET /orders" }),
      { key: "Enter" },
    );
    expect(
      within(screen.getByRole("list", { name: "Source evidence" })).getByText(
        "queue-evidence",
      ),
    ).toBeVisible();
    expect(screen.queryByText("ListQueues · eu-west-2 · provider")).toBeNull();
  });
});
