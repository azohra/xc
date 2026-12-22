import { describe, expect, it } from "vitest";
import type { FlightAnalysis } from "../src/analysis.js";
import { CLIMB_RGB, glideRgb, HOLD_RGB, performanceRuns } from "../src/performance.js";

describe("performanceRuns", () => {
  it("covers every fix without gaps, climbs emerald and glides by interpolated ratio", () => {
    expect(glideRgb(null)).toEqual(HOLD_RGB);
    expect(glideRgb(4)[0]).toBeGreaterThan(glideRgb(16)[0]);
    expect(glideRgb(16)[2]).toBeGreaterThan(glideRgb(4)[2]);

    const analysis = {
      circling: [],
      climbs: [{ startIndex: 4, topIndex: 7, endIndex: 8 }],
      glides: [
        { endIndex: 4, ratio: 10, startIndex: 0 },
        { endIndex: 11, ratio: 4, startIndex: 8 },
      ],
    } as unknown as FlightAnalysis;
    const runs = performanceRuns(analysis, 12);
    expect(runs.map(({ startIndex, endIndex }) => [startIndex, endIndex])).toEqual([
      [0, 4],
      [4, 8],
      [8, 11],
    ]);
    expect(runs[1].rgb).toBe(CLIMB_RGB);
    expect(runs[0].rgb).toEqual(glideRgb(10));
  });
});
