import { BasePage } from "../base-page";

export class WorkloadsPage extends BasePage {
  get canvas() {
    return this.page.frameLocator(
      'iframe[title="Ostya Architect workload canvas"]',
    );
  }

  get history() {
    return this.page.getByRole("combobox", { name: "View history" });
  }

  get manage() {
    return this.page.getByRole("button", { name: "Manage", exact: true });
  }

  async openLatestRevision() {
    await this.history.click();
    await this.page.getByRole("listbox").getByRole("option").first().click();
  }

  async reviewSuggestions() {
    await this.manage.click();
    const dialog = this.page.getByRole("dialog", { name: "Manage workload" });
    await dialog.getByRole("combobox", { name: "Change" }).click();
    await this.page
      .getByRole("option", { name: "Dismiss suggestions" })
      .click();
    return dialog;
  }
}
