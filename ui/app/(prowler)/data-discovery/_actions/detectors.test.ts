import { beforeEach, expect, it, vi } from "vitest";

import { auth } from "@/auth.config";
import { requestAgent } from "@/lib/architecture/agent-request";

import { listDetectors, testDetector, publishDetector } from "./detectors";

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
    Response.json({ data: { id, attributes: { counts } } });
  vi.mocked(requestAgent)
    .mockResolvedValueOnce(result(crypto.randomUUID(), [1, 0]))
    .mockResolvedValueOnce(result(session.tenantId, [0]))
    .mockResolvedValueOnce(result(session.tenantId, [1, 0]));
  expect(await testDetector(scope, input)).toBeNull();
  expect(await testDetector(scope, input)).toBeNull();
  expect(await testDetector(scope, input)).toEqual([1, 0]);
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
