import { describe, expect, it, vi } from "vitest";

import { fixtures } from "./attack-paths-page.fixtures";
import { AttackPathPageHarness } from "./attack-paths-page.harness";

describe("AttackPathPageHarness", () => {
  it("reframes an off-screen resource before expanding its findings", async () => {
    // Given - A contextual fit has left the next resource outside the canvas.
    const harness = new AttackPathPageHarness(fixtures.typical());
    const canvas = document.createElement("div");
    canvas.className = "react-flow";
    const node = document.createElement("div");
    node.className = "react-flow__node react-flow__node-resource";
    node.dataset.id = "ec2-1";
    canvas.append(node);
    document.body.append(canvas);
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 400, 300),
    );
    const bounds = vi
      .spyOn(node, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(500, 100, 80, 40));
    vi.spyOn(harness, "waitForViewportSettled").mockResolvedValue("settled");
    vi.spyOn(harness, "waitForViewportChange").mockResolvedValue();
    const fit = vi.spyOn(harness, "fit").mockImplementation(async () => {
      bounds.mockReturnValue(new DOMRect(100, 100, 80, 40));
    });
    const click = vi.spyOn(harness.user, "click").mockResolvedValue();

    // When
    await harness.expandAllFindings();

    // Then - A fit after the click alone cannot make that click actionable.
    expect(click).toHaveBeenCalledWith(node);
    expect(fit).toHaveBeenCalledBefore(click);
  });

  it("should fail graph node clicks when browser pointer interaction fails", async () => {
    // Given - A rendered graph node whose pointer interaction fails
    const harness = new AttackPathPageHarness(fixtures.typical());
    const node = document.createElement("div");
    node.className = "react-flow__node react-flow__node-resource";
    node.setAttribute("data-id", "ec2-1");
    document.body.append(node);

    const pointerError = new Error("pointer intercepted");
    const clickSpy = vi
      .spyOn(harness.user, "click")
      .mockRejectedValue(pointerError);
    const domClickSpy = vi.spyOn(node, "click");

    // When / Then
    await expect(harness.clickNode("ec2-1")).rejects.toThrow(
      "pointer intercepted",
    );
    expect(clickSpy).toHaveBeenCalledWith(node);
    expect(domClickSpy).not.toHaveBeenCalled();
  });

  it("should dispatch rapid finding clicks synchronously for race tests", async () => {
    // Given - A rendered finding node and a harness rapid-click helper
    const harness = new AttackPathPageHarness(fixtures.typical());
    const finding = document.createElement("button");
    finding.className = "react-flow__node react-flow__node-finding";
    finding.setAttribute("data-id", "f-1");
    document.body.append(finding);

    const userClickSpy = vi.spyOn(harness.user, "click");
    const domClickSpy = vi.spyOn(finding, "click");
    vi.spyOn(harness, "waitForTransition").mockResolvedValue();

    // When
    await harness.rapidlyClickFirstFindingNode(2);

    // Then
    expect(userClickSpy).not.toHaveBeenCalled();
    expect(domClickSpy).toHaveBeenCalledTimes(2);
  });
});
