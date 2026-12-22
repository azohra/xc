import { describe, expect, it } from "vitest";
import {
  flightName,
  formatAltitude,
  formatCompactFlightDuration,
  formatDeltaAltM,
  formatDeltaKm,
  formatKm,
  formatPoints,
  formatSpeed,
  formatVario,
  routeTypeLabel,
  shortPilotName,
} from "../src/format.js";

describe("flight formatters", () => {
  it("carries rounded minutes into the next hour and clamps negatives to zero", () => {
    expect(formatCompactFlightDuration(119.7 * 60)).toBe("2h");
    expect(formatCompactFlightDuration(-5)).toBe("0m");
    expect(formatCompactFlightDuration(95 * 60)).toBe("1h 35m");
  });

  it("never formats negative zero vario or deltas", () => {
    expect(formatVario(-0.04)).toBe("0.0 m/s");
    expect(formatVario(2.44)).toBe("+2.4 m/s");
    expect(formatDeltaKm(-0.04)).toBe("0.0 km");
    expect(formatDeltaKm(3.25)).toBe("+3.3 km");
    expect(formatDeltaAltM(-0.2)).toBe("0 m");
    expect(formatDeltaAltM(120)).toBe("+120 m");
  });

  it("formats altitude, speed, distance, points, pilot names, and route types", () => {
    expect(`+${formatAltitude(1388)}`).toBe("+1,388 m");
    expect(formatSpeed(42.6)).toBe("43 km/h");
    expect(formatKm(125.44)).toBe("125.4 km");
    expect(formatPoints(245.25)).toBe("245.3 pts");
    expect(shortPilotName("Justin Watts")).toBe("Justin W.");
    expect(shortPilotName("J Leus")).toBe("J Leus");
    expect(routeTypeLabel("Closed FAI Triangle")).toBe("Closed FAI");
    expect(routeTypeLabel("Custom Route")).toBe("Custom Route");
    expect(routeTypeLabel(null)).toBeNull();
    expect(flightName({ title: null, siteName: "Pemberton", regionName: "BC" })).toBe("Pemberton");
    expect(flightName({ title: null, siteName: null, regionName: null })).toBe("Unlogged site");
  });
});
