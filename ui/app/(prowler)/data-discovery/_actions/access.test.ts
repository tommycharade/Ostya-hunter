import { describe, expect, it, vi } from "vitest";

import { auth } from "@/auth.config";
import { requestAgent } from "@/lib/architecture/agent-request";

import { discoveryAccess, saveDiscoveryAccess } from "./access";

import { change, exportSources, sources } from "./index";

vi.mock("@/auth.config", () => ({ auth: vi.fn() }));
vi.mock("@/lib", () => ({
  apiBaseUrl: "https://example.invalid/api/v1",
  getAuthHeaders: vi.fn(async () => ({})),
}));
vi.mock("@/lib/architecture/agent-request", () => ({ requestAgent: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

describe("Discovery request scope", () => {
  it("sends only a complete runtime confirmation to the validation action", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetcher);
    const source = crypto.randomUUID(),
      key = crypto.randomUUID(),
      runtime = crypto.randomUUID();
    const body = { key, runtime, confirm_probe: true };
    for (const bad of [
      { key, runtime },
      { ...body, confirm_probe: false },
      { ...body, role: "other" },
      { ...body, runtime: "other" },
    ]) {
      expect(await change(source, "validate", bad)).toBe(false);
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(await change(source, "validate", body)).toBe(true);
    expect(fetcher.mock.calls[0][0]).toContain("/" + source + "/validate");
    expect(JSON.parse(fetcher.mock.calls[0][1].body).data.attributes).toEqual(
      body,
    );
  });

  it("preserves the difference between a 503 and a recovered empty list", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ data: [] }));
    vi.stubGlobal("fetch", fetcher);
    expect(await sources()).toBeNull();
    expect(await sources()).toEqual([]);
  });

  it("does not export cached metadata when export access is revoked", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 403 }));
    vi.stubGlobal("fetch", fetcher);
    expect(await exportSources()).toBeNull();
    expect(fetcher.mock.calls[0][0]).toContain("/data-discovery/export?");
    expect(fetcher.mock.calls[0][1].cache).toBe("no-store");
  });

  it("resolves a new organisation without any grants", async () => {
    const session = {
      tenantId: crypto.randomUUID(),
      userId: crypto.randomUUID(),
    };
    vi.mocked(auth).mockResolvedValue(session as never);
    vi.mocked(requestAgent).mockResolvedValue(
      Response.json({
        data: {
          id: session.tenantId,
          attributes: { rights: [], roles: [], rules: {}, frozen: false },
        },
      }),
    );
    const initial = await discoveryAccess();
    expect(initial?.access?.rights).toEqual([]);
    expect(initial?.access?.rules).toBeUndefined();
  });

  it("rejects a stale workspace and a foreign access response", async () => {
    const session = {
      tenantId: crypto.randomUUID(),
      userId: crypto.randomUUID(),
    };
    vi.mocked(auth).mockResolvedValue(session as never);
    expect(
      await saveDiscoveryAccess("old:scope", {
        enabled: true,
        read: [],
        configure: [],
        scan: [],
        evidence: [],
        review: [],
        export: [],
      }),
    ).toBe(false);
    expect(requestAgent).not.toHaveBeenCalled();
    vi.mocked(requestAgent).mockResolvedValue(
      Response.json({
        data: { id: crypto.randomUUID(), attributes: { rights: ["read"] } },
      }),
    );
    expect(await discoveryAccess()).toBeNull();
  });
});

it("rejects fixed windows and missing consent for recurring scans", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", fetcher);
  const source = crypto.randomUUID();
  const body = {
    runtime: crypto.randomUUID(),
    key: crypto.randomUUID(),
    previous: null,
    confirm_schedule: true,
    frequency: "1",
    mode: "full",
    rule: "clarify",
    bytes: 1048576,
    seconds: "120",
    units: "10",
    hours: "1",
  };
  for (const changes of [
    { frequency: "0" },
    { until: "2026-12-12T11:00:00Z" },
    { confirm_schedule: false },
    { previous: "other" },
  ]) {
    expect(await change(source, "schedule", { ...body, ...changes })).toBe(
      false,
    );
  }
  expect(fetcher).not.toHaveBeenCalled();
  expect(await change(source, "schedule", body)).toBe(true);
  expect(JSON.parse(fetcher.mock.calls[0][1].body).data.attributes).toEqual({
    ...body,
    frequency: 1,
    seconds: 120,
    units: 10,
    hours: 1,
  });
});
