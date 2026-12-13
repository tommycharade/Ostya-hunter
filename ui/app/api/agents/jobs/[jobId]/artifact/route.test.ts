import { afterEach, describe, expect, it, vi } from "vitest";

import { GET } from "./route";

vi.mock("@/lib", () => ({
  apiBaseUrl: "https://ostya.example/api",
  getAuthHeaders: async () => ({ Authorization: "test" }),
}));
const jobId = "a398a7ce-5777-4124-85f1-bef14627ddbc";
const read = () =>
  GET(new Request("https://example.test"), {
    params: Promise.resolve({ jobId }),
  });
afterEach(() => {
  vi.unstubAllGlobals();
});
describe("private report", () => {
  it("returns only the authenticated response bytes as an attachment", async () => {
    const transport = vi.fn().mockResolvedValue(
      new Response('{"ok":true}', {
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", transport);
    const result = await read();
    expect(result.status).toBe(200);
    expect(result.headers.get("Content-Disposition")).toContain("attachment");
    expect(result.headers.get("Cache-Control")).toContain("no-store");
    expect(await result.json()).toEqual({ ok: true });
    expect(transport.mock.calls[0][1]).toMatchObject({
      cache: "no-store",
      redirect: "manual",
      headers: { Authorization: "test" },
    });
  });
  it.each([303, 403, 404, 500])(
    "does not disclose redirects or upstream errors (%i)",
    async (status) => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          new Response("secret", {
            status,
            headers: {
              Location: "https://example.s3.eu-west-2.amazonaws.com/hidden",
            },
          }),
        ),
      );
      const result = await read();
      expect(result.status).toBe(404);
      expect(result.headers.has("Location")).toBe(false);
      expect(await result.text()).not.toContain("secret");
    },
  );
});
