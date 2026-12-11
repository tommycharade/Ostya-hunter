import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { formatYAxisTick } from "./line-chart.utils";
import { CustomXAxisTickWithToday } from "./shared/custom-axis-tick";

describe("formatYAxisTick", () => {
  describe("when findings counts are large", () => {
    it("should compact six-digit values so Y-axis labels do not overflow", () => {
      // Given
      const tickValue = 150000;

      // When
      const formattedValue = formatYAxisTick(tickValue);

      // Then
      expect(formattedValue).toBe("150K");
    });

    it("should compact million-scale values", () => {
      // Given
      const tickValue = 1200000;

      // When
      const formattedValue = formatYAxisTick(tickValue);

      // Then
      expect(formattedValue).toBe("1.2M");
    });
  });

  describe("when findings counts are small", () => {
    it("should keep values below 1000 readable without compact notation", () => {
      // Given
      const tickValue = 999;

      // When
      const formattedValue = formatYAxisTick(tickValue);

      // Then
      expect(formattedValue).toBe("999");
    });
  });
});

describe("severity chart date buckets", () => {
  it("labels the first day of the UTC month as today", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-01T01:00:00Z"));
      const date = "2026-12-01";
      const data = [{ date: "2026-11-30" }, { date }];

      render(
        <svg>
          <CustomXAxisTickWithToday
            x={0}
            y={0}
            index={1}
            payload={{ value: date }}
            data={data}
          />
        </svg>,
      );

      expect(screen.getByText("1")).toBeInTheDocument();
      expect(screen.getByText("Dec")).toBeInTheDocument();
      expect(screen.getByText("(today)")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
