import { act, render, screen } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { DateWithTime } from "./date-with-time";

describe("DateWithTime", () => {
  it("hydrates the UTC timestamp and then shows the browser calendar day and time", async () => {
    const resolveOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
    let timeZone = "UTC";
    vi.spyOn(
      Intl.DateTimeFormat.prototype,
      "resolvedOptions",
    ).mockImplementation(function (this: Intl.DateTimeFormat) {
      return { ...resolveOptions.call(this), timeZone };
    });

    const timestamp = <DateWithTime dateTime="2026-12-11T23:35:00Z" />;
    const container = document.createElement("div");
    container.innerHTML = renderToString(timestamp);
    expect(container.textContent).toBe("Dec 11, 202611:35PM UTC");

    timeZone = "Pacific/Auckland";
    const onRecoverableError = vi.fn();
    let root: ReturnType<typeof hydrateRoot> | undefined;
    try {
      await act(async () => {
        root = hydrateRoot(container, timestamp, { onRecoverableError });
      });
      expect(onRecoverableError).not.toHaveBeenCalled();
      expect(container.textContent).toBe("Dec 12, 202612:35PM AUC");
    } finally {
      await act(async () => root?.unmount());
    }
  });

  it("uses a single dash placeholder when date is empty", () => {
    render(<DateWithTime dateTime="" />);

    expect(screen.getByText("-")).toBeInTheDocument();
    expect(screen.queryByText("--")).not.toBeInTheDocument();
  });
});
