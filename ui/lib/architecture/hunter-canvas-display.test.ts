import { describe, expect, it } from "vitest";

import {
  defaultDiagramDisplay,
  migrateDiagramDisplay,
  resolveDiagramEngine,
} from "../../architect-canvas/upstream/src/lib/diagram-display";

describe("the Hunter canvas renderer", () => {
  it("uses ELK Layered for new preferences and preferences without a renderer", () => {
    expect(defaultDiagramDisplay.engine).toBe("elk");
    expect(resolveDiagramEngine({})).toBe("elk");
    expect(
      migrateDiagramDisplay({
        layout: "horizontal",
        spacing: "compact",
        view: "readable",
      }),
    ).toMatchObject({ view: "readable", engine: "elk" });
  });

  it("preserves an explicit renderer preference", () => {
    expect(resolveDiagramEngine({ engine: "ostya" })).toBe("ostya");
    expect(resolveDiagramEngine({ engine: "elk" })).toBe("elk");
    expect(
      migrateDiagramDisplay({
        layout: "automatic",
        spacing: "compact",
        view: "overview",
        engine: "ostya",
      }).engine,
    ).toBe("ostya");
  });
});
