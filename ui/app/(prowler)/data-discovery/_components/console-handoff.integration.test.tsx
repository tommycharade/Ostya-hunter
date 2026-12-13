import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { render } from "@/__tests__/render-browser";

import { ConsoleHandoff } from "./console-handoff";

const source = crypto.randomUUID();
const runtime = crypto.randomUUID();
const stack = "OstyaDiscoveryReader-" + "a".repeat(32);
const handoff = {
  source,
  runtime,
  stack,
  account: "222222222222",
  region: "eu-west-2" as const,
  expires: "2030-12-19T12:15:00Z",
  ticket: "opaque-ticket",
  template: '{"Description":"synthetic"}',
  digest: "b".repeat(64),
};
const button = (name: string) => page.getByRole("button", { name });

it("keeps credentials out of links and confirms the output separately", async () => {
  const begin = vi.fn().mockResolvedValue(handoff);
  const finish = vi
    .fn()
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  const done = vi.fn();
  await render(
    <ConsoleHandoff
      source={source}
      runtime={runtime}
      begin={begin}
      finish={finish}
      done={done}
    />,
  );
  await button("Set up in AWS").click();
  const link = page.getByRole("link", { name: /Open CloudFormation/ });
  await expect
    .element(link)
    .toHaveAttribute(
      "href",
      "https://eu-west-2.console.aws.amazon.com/cloudformation/home?region=eu-west-2#/stacks/create/template",
    );
  await expect.element(link).toHaveAttribute("rel", "noopener noreferrer");
  await expect.element(button("Confirm stack output")).toBeDisabled();
  const role = "arn:aws:iam::222222222222:role/" + stack;
  await page.getByLabelText("ContentRole output").fill(role);
  await button("Confirm stack output").click();
  await expect.element(page.getByRole("alert")).toBeVisible();
  expect(done).not.toHaveBeenCalled();
  await button("Confirm stack output").click();
  expect(finish).toHaveBeenCalledWith(source, runtime, handoff.ticket, role);
  expect(done).toHaveBeenCalledOnce();
});

it("offers recovery when a stale tab loses access", async () => {
  await render(
    <ConsoleHandoff
      source={source}
      runtime={runtime}
      begin={vi.fn().mockResolvedValue(null)}
      finish={vi.fn()}
      done={vi.fn()}
    />,
  );
  await button("Set up in AWS").click();
  await expect.element(page.getByRole("alert")).toBeVisible();
  await expect.element(page.getByRole("link")).not.toBeInTheDocument();
});

it("downloads just the approved template and keeps the return ticket private", async () => {
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => {});
  const url = vi.spyOn(URL, "createObjectURL");
  try {
    const begin = vi.fn().mockResolvedValue(handoff);
    await render(
      <ConsoleHandoff
        source={source}
        runtime={runtime}
        begin={begin}
        finish={vi.fn()}
        done={vi.fn()}
      />,
    );
    await button("Set up in AWS").click();
    await button("Download template").click();
    expect(click).toHaveBeenCalledOnce();
    const anchor = click.mock.contexts[0] as HTMLAnchorElement;
    expect(anchor.download).toBe(stack + ".json");
    expect(anchor.href).toMatch(/^blob:/);
    const content = url.mock.calls.at(-1)?.[0] as Blob;
    expect(await content.text()).toBe(handoff.template);
    await button("Renew setup").click();
    expect(begin).toHaveBeenCalledTimes(2);
  } finally {
    click.mockRestore();
    url.mockRestore();
  }
});
