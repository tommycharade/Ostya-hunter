import { beforeEach, expect, it, vi } from "vitest";

import { auth } from "@/auth.config";
import { requestAgent } from "@/lib/architecture/agent-request";

import {
  draftDetector,
  listDetectors,
  testDetector,
  publishDetector,
} from "./detectors";

vi.mock("@/auth.config", () => ({ auth: vi.fn() }));
vi.mock("@/lib/architecture/agent-request", () => ({ requestAgent: vi.fn() }));

const session = { tenantId: crypto.randomUUID(), userId: crypto.randomUUID() };
const scope = session.tenantId + ":" + session.userId;
const rule = {
  definition: { kind: "exact", value: "Project Orchid" },
  samples: ["Project Orchid", "Marigold"],
} as const;
const input = { ...rule, samples: [...rule.samples] };
const publication = {
  ...input,
  name: "Test project",
  classification: "Confidential",
  enabled: true,
  confirm: true as const,
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(auth).mockResolvedValue(session as never);
});

it("rejects a stale workspace or an oversized preview before sending samples", async () => {
  expect(await listDetectors("other")).toBeNull();
  expect(await testDetector("other", input)).toBeNull();
  expect(await publishDetector("other", publication)).toBeNull();
  expect(
    await testDetector(scope, { ...input, samples: ["x".repeat(513)] }),
  ).toBeNull();
  expect(requestAgent).not.toHaveBeenCalled();
});

it("discards a library when the organisation changes during the request", async () => {
  vi.mocked(auth)
    .mockResolvedValueOnce(session as never)
    .mockResolvedValueOnce({
      ...session,
      tenantId: crypto.randomUUID(),
    } as never);
  const response = () =>
    Response.json({ data: [], meta: { tenant: session.tenantId } });
  vi.mocked(requestAgent)
    .mockResolvedValueOnce(response())
    .mockResolvedValueOnce(response());
  expect(await listDetectors(scope)).toBeNull();
  expect(await listDetectors(scope)).toEqual([]);
});

it("requires one valid result per example and the active tenant", async () => {
  const result = (id: string, counts: number[]) =>
    Response.json({
      data: {
        type: "discovery-detector-tests",
        id,
        attributes: { counts, spans: [[[0, 14]], []] },
      },
    });
  vi.mocked(requestAgent)
    .mockResolvedValueOnce(result(crypto.randomUUID(), [1, 0]))
    .mockResolvedValueOnce(result(session.tenantId, [0]))
    .mockResolvedValueOnce(result(session.tenantId, [1, 0]));
  expect(await testDetector(scope, input)).toBeNull();
  expect(await testDetector(scope, input)).toBeNull();
  expect(await testDetector(scope, input)).toEqual({
    counts: [1, 0],
    spans: [[[0, 14]], []],
  });
});

it("checks tenant ownership of a published revision", async () => {
  const data = {
    id: crypto.randomUUID(),
    type: "discovery-detectors",
    attributes: { ...publication, revision: 1, family: crypto.randomUUID() },
  };
  vi.mocked(requestAgent)
    .mockResolvedValueOnce(
      Response.json({ data, meta: { tenant: crypto.randomUUID() } }),
    )
    .mockResolvedValueOnce(
      Response.json({ data, meta: { tenant: session.tenantId } }),
    );
  expect(await publishDetector(scope, publication)).toBeNull();
  expect(await publishDetector(scope, publication)).toMatchObject({
    id: data.id,
    name: publication.name,
  });
});

it("validates the draft scope, schema and active user on return", async () => {
  const description = 'Match the exact phrase "Project Orchid"';
  expect(await draftDetector("other", description)).toBeNull();
  expect(await draftDetector(scope, "x".repeat(361))).toBeNull();
  expect(requestAgent).not.toHaveBeenCalled();
  const response = (attributes: object = input, id = session.tenantId) =>
    Response.json({
      data: { type: "discovery-detector-drafts", id, attributes },
    });
  vi.mocked(requestAgent)
    .mockResolvedValueOnce(response())
    .mockResolvedValueOnce(response(input, crypto.randomUUID()))
    .mockResolvedValueOnce(response({ ...input, confirm: true }))
    .mockResolvedValueOnce(
      response({ ...input, definition: { kind: "regex", value: ".*" } }),
    )
    .mockResolvedValueOnce(response());
  vi.mocked(auth)
    .mockResolvedValueOnce(session as never)
    .mockResolvedValueOnce({
      ...session,
      userId: crypto.randomUUID(),
    } as never);
  for (let i = 0; i < 4; i++)
    expect(await draftDetector(scope, description)).toBeNull();
  expect(await draftDetector(scope, description)).toEqual(input);
  expect(requestAgent).toHaveBeenLastCalledWith(
    "data-discovery/draft-detector",
    "POST",
    { data: { type: "discovery-sources", attributes: { description } } },
  );
});

it("rejects overlapping, missing, reversed or out of bounds preview spans", async () => {
  const sample = { ...input, samples: ["✨ Orchid"] };
  for (const spans of [
    [],
    [[[0, 0]]],
    [[[-1, 2]]],
    [[[3, 2]]],
    [[[0, 9]]],
    [
      [
        [2, 5],
        [4, 8],
      ],
    ],
    [[]],
  ]) {
    vi.mocked(requestAgent).mockResolvedValueOnce(
      Response.json({
        data: {
          id: session.tenantId,
          type: "discovery-detector-tests",
          attributes: { counts: [spans[0]?.length || 1], spans },
        },
      }),
    );
    expect(await testDetector(scope, sample)).toBeNull();
  }
});
