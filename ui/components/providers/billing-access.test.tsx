import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import { BillingAccess } from "./billing-access";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/actions/architecture/billing-access", () => ({
  billingAccess: request,
}));
beforeEach(() => request.mockReset());

it("waits for opt-in, supports retry and confirms revocation", async () => {
  const user = userEvent.setup();
  request
    .mockResolvedValueOnce({
      state: "pending",
      setup: "token",
      template: { Resources: {} },
    })
    .mockResolvedValueOnce({
      state: "pending",
      setup: "token",
      error: "access-denied",
    })
    .mockResolvedValueOnce({ state: "enabled", setup: "token" })
    .mockResolvedValueOnce({ state: "off" });
  render(<BillingAccess providerId="account" />);
  expect(request).not.toHaveBeenCalled();
  await user.click(
    screen.getByRole("button", { name: "Set up billing access" }),
  );
  expect(request).toHaveBeenCalledWith("account", "prepare", undefined);
  expect(
    await screen.findByRole("link", { name: /Download template/ }),
  ).toHaveAttribute("download");
  await user.click(screen.getByRole("button", { name: "Verify access" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/denied/);
  await user.click(screen.getByRole("button", { name: "Verify access" }));
  expect(request).toHaveBeenLastCalledWith("account", "verify", "token");
  expect(
    await screen.findByRole("link", { name: /Open Agents/ }),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Disable access" }));
  expect(request).toHaveBeenCalledTimes(3);
  await user.click(screen.getByRole("button", { name: "Confirm disable" }));
  expect(request).toHaveBeenLastCalledWith("account", "disable", "token");
  expect(await screen.findByRole("status")).toHaveTextContent(/disabled/);
});
it("lets the user retry when access is unavailable", async () => {
  request.mockResolvedValueOnce({ error: "forbidden" });
  render(<BillingAccess providerId="account" />);
  await userEvent.click(
    screen.getByRole("button", { name: "Set up billing access" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /billing and provider/,
  );
  expect(
    screen.getByRole("button", { name: "Set up billing access" }),
  ).toBeEnabled();
});
