import { NextRequest, NextResponse } from "next/server";
import { expect, it, vi } from "vitest";

vi.mock("@/auth.config", () => ({
  auth: () => async () => {
    const response = NextResponse.next();
    response.headers.set("content-security-policy", "default-src 'self'");
    response.headers.append(
      "Set-Cookie",
      "__Secure-authjs.session-token.0=rotated; HttpOnly; Path=/; Secure",
    );
    response.headers.append(
      "Set-Cookie",
      "__Secure-authjs.session-token.1=; Max-Age=0; Path=/; Secure",
    );
    response.headers.append("Set-Cookie", "theme=light; Path=/");
    return response;
  },
}));
vi.mock("@/lib/registry/access.server", () => ({
  evaluateRegistryAccess: vi.fn(),
}));
import proxy from "./proxy";

it("uses the proxy's rotated session in the same server render, removing old chunks only", async () => {
  const req = new NextRequest("https://app.example/agents", {
    headers: {
      cookie:
        "__Secure-authjs.session-token.0=stale; __Secure-authjs.session-token.1=tail; theme=dark",
    },
  });
  const response = (await proxy(req as never, {} as never)) as Response;
  const cookie = response.headers.get("x-middleware-request-cookie");
  expect(cookie).toContain("__Secure-authjs.session-token.0=rotated");
  expect(cookie).toContain("theme=dark");
  expect(cookie).not.toMatch(/stale|tail|token\.1/);
  expect(response.headers.get("content-security-policy")).toContain(
    "default-src",
  );
  expect(response.headers.get("set-cookie")).toContain("HttpOnly");
  expect(response.headers.has("cookie")).toBe(false);
});
