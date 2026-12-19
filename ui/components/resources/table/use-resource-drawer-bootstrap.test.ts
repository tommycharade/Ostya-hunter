import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { sourcesMock, getResourceDrawerDataMock } = vi.hoisted(() => ({
  getResourceDrawerDataMock: vi.fn(),
  sourcesMock: vi.fn(),
}));

vi.mock("@/app/(prowler)/data-discovery/_actions", () => ({
  sources: sourcesMock,
}));

vi.mock("@/actions/resources", () => ({
  getResourceDrawerData: getResourceDrawerDataMock,
}));

import { FINDING_STATUS } from "@/types/components";
import {
  FINDING_TRIAGE_STATUS,
  type FindingTriageSummary,
} from "@/types/findings-triage";
import type { ResourceFinding } from "@/types/resources";

import { useResourceDrawerBootstrap } from "./use-resource-drawer-bootstrap";

function makeTriageSummary(
  overrides?: Partial<FindingTriageSummary>,
): FindingTriageSummary {
  return {
    findingId: "finding-1",
    findingUid: "uid-1",
    triageId: "triage-1",
    notesCount: 0,
    status: FINDING_TRIAGE_STATUS.UNDER_REVIEW,
    label: "Under Review",
    hasVisibleNote: false,
    isMuted: false,
    canEdit: true,
    billingHref: "https://prowler.com/pricing",
    ...overrides,
  };
}

function makeFinding(overrides?: Partial<ResourceFinding>): ResourceFinding {
  return {
    type: "findings",
    id: "finding-1",
    triage: makeTriageSummary(),
    attributes: {
      status: FINDING_STATUS.MANUAL,
      severity: "critical",
      muted: false,
      muted_reason: undefined,
      updated_at: "2026-03-30T10:05:00Z",
      check_metadata: {
        checktitle: "S3 public access",
      },
    },
    ...overrides,
  };
}

function renderBootstrap(findingsReloadNonce = 0, uid = "resource-uid-1") {
  return renderHook(
    ({ resourceUid }) =>
      useResourceDrawerBootstrap({
        resourceId: "resource-1",
        resourceUid,
        providerId: "provider-1",
        providerType: "aws",
        currentPage: 1,
        pageSize: 10,
        searchQuery: "",
        findingsReloadNonce,
      }),
    { initialProps: { resourceUid: uid } },
  );
}

describe("useResourceDrawerBootstrap", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getResourceDrawerDataMock.mockResolvedValue({
      findings: [makeFinding()],
      findingsMeta: null,
      providerOrg: null,
      resourceTags: {},
    });
  });

  it("shows the latest scan's detector labels alongside built-in and unknown matches", async () => {
    sourcesMock.mockResolvedValueOnce([
      {
        attributes: {
          overview: {
            latest: {
              at: "2026-12-18T12:00:00Z",
              coverage: "FULL",
              detector_labels: { CUSTOM_a: "Staff reference · v2" },
              summary: {
                matches: { EMAIL_ADDRESS: 1, CUSTOM_a: 2, CUSTOM_b: 1 },
              },
            },
          },
        },
      },
    ]);
    const { result } = renderBootstrap(0, "arn:aws:s3:::fixture");
    await waitFor(() =>
      expect(result.current.discovery).toContain(
        "4 occurrences · Email addresses · Staff reference · v2 · Custom detector",
      ),
    );
    expect(result.current.discovery).not.toContain("CUSTOM_");
  });

  it("clears discovery evidence when switching to another resource", async () => {
    sourcesMock.mockResolvedValue([]);
    const { result, rerender } = renderBootstrap(0, "arn:aws:s3:::fixture");
    await waitFor(() => expect(result.current.discovery).toBe("Unassessed"));
    expect(sourcesMock).toHaveBeenCalledWith("resource-1");
    rerender({
      resourceUid: "arn:aws:ec2:eu-west-2:123456789012:instance/i-1",
    });
    expect(result.current.discovery).toBe("");
    await waitFor(() => expect(result.current.findingsLoading).toBe(false));
  });

  it("should patch finding triage locally without reloading drawer data", async () => {
    // Given
    const { result } = renderBootstrap();

    await waitFor(() => expect(result.current.findingsLoading).toBe(false));
    const loadCount = getResourceDrawerDataMock.mock.calls.length;

    // When
    act(() => {
      result.current.patchTriageUpdate({
        findingId: "finding-1",
        findingUid: "uid-1",
        triageId: "triage-1",
        notesCount: 0,
        status: FINDING_TRIAGE_STATUS.RESOLVED,
        previousStatus: FINDING_TRIAGE_STATUS.UNDER_REVIEW,
        isMuted: false,
        manualPassEvidence: "Verified by the control owner.",
      });
    });

    // Then
    expect(result.current.findingsData[0]?.triage).toEqual(
      expect.objectContaining({
        status: FINDING_TRIAGE_STATUS.RESOLVED,
        label: "Resolved",
        manualPassProvenance: "Manually verified",
      }),
    );
    expect(result.current.findingsData[0]?.attributes.status).toBe("PASS");
    expect(getResourceDrawerDataMock).toHaveBeenCalledTimes(loadCount);
  });
});
