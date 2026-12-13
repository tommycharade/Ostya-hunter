import { expect, it, vi } from "vitest";

import { auth } from "@/auth.config";
import { requestAgent } from "@/lib/architecture/agent-request";

import {
  listInventory,
  prepareScope,
  approveScope,
  disconnectSource,
} from "./setup";
vi.mock("@/auth.config", () => ({ auth: vi.fn() }));
vi.mock("@/lib/architecture/agent-request", () => ({ requestAgent: vi.fn() }));
const session = { tenantId: crypto.randomUUID(), userId: crypto.randomUUID() };
const workspace = session.tenantId + ":" + session.userId;
it("rejects stale tabs before reading inventory or posting consent", async () => {
  vi.mocked(auth).mockResolvedValue(session as never);
  expect(await listInventory("other", "", 1)).toBeNull();
  expect(
    await approveScope("other", {
      ticket: "encrypted",
      consent: true,
      digest: "a".repeat(64),
    }),
  ).toBe(false);
  expect(await disconnectSource("other", crypto.randomUUID())).toBe(false);
  expect(requestAgent).not.toHaveBeenCalled();
});
it("checks bounds, tenant and response type before rendering a review", async () => {
  vi.mocked(auth).mockResolvedValue(session as never);
  expect(await listInventory(workspace, "", 0)).toBeNull();
  vi.mocked(requestAgent).mockResolvedValue(
    Response.json({ data: { id: crypto.randomUUID(), attributes: {} } }),
  );
  expect(
    await prepareScope(workspace, {
      asset: crypto.randomUUID(),
      mode: "logs",
      selector: "",
      version: "",
      kms: "",
    }),
  ).toBeNull();
  expect(requestAgent).toHaveBeenCalledOnce();
});
