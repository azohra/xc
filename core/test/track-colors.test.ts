import { describe, expect, it } from "vitest";
import { HOLD_RGB } from "../src/performance.js";
import { aglRgb, altitudeRgb, fixColorsForTrack, ghostRgb, varioRgb } from "../src/track-colors.js";

describe("track color ramps", () => {
  it("maps vario across crimson sink, neutral slate, and emerald/lime climb", () => {
    const sink = varioRgb(-3.5);
    const zero = varioRgb(0);
    const climb = varioRgb(3.0);
    expect(sink[0]).toBeGreaterThan(sink[1]);
    expect(climb[1]).toBeGreaterThan(zero[1]);
  });

  it("maps altitude hypsometrically toward bright ice-white at cloudbase", () => {
    const valley = altitudeRgb(600, 600, 3200);
    const cloudbase = altitudeRgb(3200, 600, 3200);
    expect(valley[2]).toBeGreaterThan(valley[0]);
    expect(cloudbase[0]).toBeGreaterThan(220);
    expect(cloudbase[1]).toBeGreaterThan(230);
    expect(cloudbase[2]).toBeGreaterThan(240);
  });

  it("colors ridge-scratching low AGL warm coral and falls back to slate when ground is missing", () => {
    const low = aglRgb(30);
    const high = aglRgb(900);
    expect(low[0]).toBeGreaterThan(220);
    expect(high[2]).toBeGreaterThan(high[0]);
    expect(aglRgb(null)).toEqual(HOLD_RGB);
  });

  it("supports all six track color modes including ghost race cyan ramp", () => {
    const altitudes = [1000, 1500, 2200];
    const varioMs = [-2, 0, 2.5];
    const groundM = new Float32Array([960, 1100, 1200]);
    const pilotRgb: [number, number, number] = [225, 29, 46];
    for (const mode of ["performance", "vario", "altitude", "agl", "pilot", "ghost"] as const) {
      const colors = fixColorsForTrack({
        altitudes,
        analysis: undefined,
        groundM,
        mode,
        pilotRgb,
        varioMs,
      });
      expect(colors).toHaveLength(3);
      if (mode === "pilot") expect(colors[0]).toEqual(pilotRgb);
      if (mode === "ghost") expect(colors[2][2]).toBeGreaterThan(220);
    }
    expect(ghostRgb(3)[2]).toBeGreaterThan(240);
  });
});
