import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OrganisationBoundary } from "./organisation-boundary";

const auth = vi.hoisted(() => ({ tenantId: "one", userId: "alice" }));
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: auth, status: "authenticated" }),
}));
describe("organisation boundary", () => {
  afterEach(() => {
    auth.tenantId = "one";
    auth.userId = "alice";
    vi.unstubAllGlobals();
  });
  it("unmounts stale results on a change of user or organisation", () => {
    const content = (
      <OrganisationBoundary scope="one:alice">
        private result
      </OrganisationBoundary>
    );
    const { rerender } = render(content);
    expect(screen.getByText("private result")).toBeInTheDocument();
    auth.tenantId = "other";
    rerender(
      <OrganisationBoundary scope="one:alice">late reply</OrganisationBoundary>,
    );
    expect(screen.queryByText("private result")).not.toBeInTheDocument();
    expect(screen.queryByText("late reply")).not.toBeInTheDocument();
    auth.tenantId = "one";
    auth.userId = "bob";
    rerender(content);
    expect(screen.queryByText("private result")).not.toBeInTheDocument();
  });

  it.each(["switch", "back"])(
    "clears the conversation on %s and blocks late results",
    async (event) => {
      vi.resetModules();
      const { OrganisationBoundary: Boundary } = await import(
        "./organisation-boundary"
      );
      let notify: (() => void) | undefined;
      const close = vi.fn();
      vi.stubGlobal(
        "BroadcastChannel",
        class {
          constructor(name: string) {
            expect(name).toBe("ostya-workspace-changed");
          }
          addEventListener(name: string, handler: () => void) {
            if (name === "message") notify = handler;
          }
          close = close;
        },
      );
      const { rerender, unmount } = render(
        <Boundary scope="one:alice">private report</Boundary>,
      );
      expect(screen.getByText("private report")).toBeInTheDocument();
      act(() => {
        if (event === "switch") notify?.();
        else
          window.dispatchEvent(
            Object.assign(new Event("pageshow"), { persisted: true }),
          );
      });
      expect(screen.queryByText("private report")).not.toBeInTheDocument();
      rerender(<Boundary scope="one:alice">late result</Boundary>);
      expect(screen.queryByText("late result")).not.toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: "Reload Agents" }),
      ).toHaveAttribute("href", "/agents");
      unmount();
      expect(close).toHaveBeenCalled();
    },
  );
});
