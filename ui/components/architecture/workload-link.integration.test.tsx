import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { render } from "@/__tests__/render-browser";

import { WorkloadLink } from "./workload-link";

const { lookup, push } = vi.hoisted(() => ({ lookup: vi.fn(), push: vi.fn() }));
vi.mock("@/actions/architecture/workloads", () => ({
  matchingWorkloads: lookup,
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ push }),
}));

it("looks up the authorised asset and focuses the selected database table", async () => {
  lookup.mockResolvedValue([
    {
      id: "workload",
      name: "Shop",
      environments: [{ key: "production", match: "confirmed" }],
    },
  ]);
  await render(<WorkloadLink resource="project" focus="table" />);
  await page.getByRole("button", { name: "View architecture" }).click();
  expect(lookup).toHaveBeenCalledWith("project");
  expect(push).toHaveBeenCalledWith(
    "/workloads/workload?environment=production&focus=table",
  );
});
