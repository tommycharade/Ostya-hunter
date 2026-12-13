import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { PolicyEditor } from "./policy-editor";

const role = {
  id: "ac44d2f1-12aa-442d-befb-79786467d9b4",
  name: "Analysts",
  manage_scans: true,
  manage_billing: true,
};
const settings = {
  roles: [role],
  monthly_used: 2,
  monthly_ceiling: 30,
  lifecycle: "active",
  used: {},
  rules: {},
};
describe("Organisation agent access", () => {
  it("enables a role with dependent read access and explicitly saves the monthly limit", async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(true);
    render(<PolicyEditor settings={settings} save={save} />);
    const enabled = screen.getByRole("switch", {
      name: "Enable Threat Modeller",
    });
    expect(enabled).not.toBeChecked();
    await user.click(enabled);
    await user.click(
      screen.getByRole("checkbox", {
        name: "Analysts can run Threat Modeller",
      }),
    );
    expect(
      screen.getByRole("checkbox", {
        name: "Analysts can read Threat Modeller",
      }),
    ).toBeChecked();
    const limit = screen.getByRole("spinbutton", {
      name: "Monthly run limit for Threat Modeller",
    });
    await user.clear(limit);
    await user.type(limit, "8");
    expect(save).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole("button", { name: "Save Threat Modeller" }),
    );
    expect(save).toHaveBeenCalledWith("architecture_threat_modeller", {
      enabled: true,
      monthly_limit: 8,
      read_roles: [role.id],
      run_roles: [role.id],
      download_roles: [],
    });
    expect(await screen.findByText("Access saved.")).toBeVisible();
  });
  it("removes dependent permissions and reports an unsuccessful save", async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(false);
    render(
      <PolicyEditor
        settings={{
          ...settings,
          rules: {
            cloud_cost_analyst: {
              enabled: true,
              monthly_limit: 10,
              read_roles: [role.id],
              run_roles: [role.id],
              download_roles: [role.id],
            },
          },
        }}
        save={save}
      />,
    );
    await user.click(
      screen.getByRole("checkbox", {
        name: "Analysts can read Cloud Cost Analyst",
      }),
    );
    expect(
      screen.getByRole("checkbox", {
        name: "Analysts can download Cloud Cost Analyst",
      }),
    ).not.toBeChecked();
    expect(
      screen.getByRole("checkbox", {
        name: "Analysts can run Cloud Cost Analyst",
      }),
    ).not.toBeChecked();
    await user.click(
      screen.getByRole("button", { name: "Save Cloud Cost Analyst" }),
    );
    expect(await screen.findByRole("alert")).toBeVisible();
  });
});
