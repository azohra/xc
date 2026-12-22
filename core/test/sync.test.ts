import { describe, expect, it } from "vitest";
import { analyzeFlight, circlingAt, windBy } from "../src/analysis.js";
import {
  alignTrackFile,
  defaultSyncModeForFlights,
  hasMixedFlightDates,
  resolveSyncMode,
  shiftFlightAnalysis,
  toRealMs,
  toSceneMs,
  trackFirstFixMs,
  trackOffsetMs,
} from "../src/sync.js";
import type { FlightTrackFile } from "../src/types.js";

const sampleTrack: FlightTrackFile = {
  version: 2,
  id: "f-2",
  startMs: 1_700_100_000_000,
  seconds: [10, 20, 30],
  longitudes: [-117.4, -117.41, -117.42],
  latitudes: [49.2, 49.21, 49.22],
  altitudes: [1400, 1500, 1600],
  altitudesBaro: null,
};

describe("flight replay time synchronization", () => {
  it("detects mixed flight dates and defaults to takeoff sync across dates", () => {
    const sameDay = [{ flightDate: "2026-07-21" }, { flightDate: "2026-07-21" }];
    const mixedDays = [{ flightDate: "2026-07-21" }, { flightDate: "2026-08-04" }];

    expect(hasMixedFlightDates([{ flightDate: "2026-07-21" }])).toBe(false);
    expect(hasMixedFlightDates(sameDay)).toBe(false);
    expect(hasMixedFlightDates(mixedDays)).toBe(true);

    expect(defaultSyncModeForFlights(sameDay)).toBe("clock");
    expect(defaultSyncModeForFlights(mixedDays)).toBe("takeoff");
  });

  it("forces takeoff sync on mixed dates while allowing clock or takeoff on same-day sets", () => {
    const sameDay = [{ flightDate: "2026-07-21" }, { flightDate: "2026-07-21" }];
    const mixedDays = [{ flightDate: "2026-07-21" }, { flightDate: "2026-08-04" }];

    expect(resolveSyncMode([{ flightDate: "2026-07-21" }], "takeoff")).toBe("clock");
    expect(resolveSyncMode(sameDay, null)).toBe("clock");
    expect(resolveSyncMode(sameDay, "takeoff")).toBe("takeoff");
    expect(resolveSyncMode(mixedDays, "clock")).toBe("takeoff");
  });

  it("aligns tracks onto the primary takeoff anchor without copying columnar arrays", () => {
    const anchorMs = 1_700_000_000_000;
    const firstFixMs = trackFirstFixMs(sampleTrack);
    expect(firstFixMs).toBe(1_700_100_010_000);

    const clockOffset = trackOffsetMs({ anchorMs, firstFixMs, syncMode: "clock" });
    expect(clockOffset).toBe(0);
    expect(alignTrackFile(sampleTrack, clockOffset)).toBe(sampleTrack);

    const takeoffOffset = trackOffsetMs({ anchorMs, firstFixMs, syncMode: "takeoff" });
    const aligned = alignTrackFile(sampleTrack, takeoffOffset);
    expect(trackFirstFixMs(aligned)).toBe(anchorMs);
    expect(aligned.seconds).toBe(sampleTrack.seconds);
    expect(aligned.altitudes).toBe(sampleTrack.altitudes);

    const sceneMoment = toSceneMs(firstFixMs + 15_000, takeoffOffset);
    expect(sceneMoment).toBe(anchorMs + 15_000);
    expect(toRealMs(sceneMoment, takeoffOffset)).toBe(firstFixMs + 15_000);
  });

  it("shifts cached FlightAnalysis timestamps identically to re-analyzing an aligned track", () => {
    const startMs = 1_700_100_000_000;
    const seconds: number[] = [];
    const longitudes: number[] = [];
    const latitudes: number[] = [];
    const altitudes: number[] = [];

    const baseLng = -117.4;
    const baseLat = 49.2;
    const mPerDegLat = 111_320;
    const mPerDegLng = mPerDegLat * Math.cos((baseLat * Math.PI) / 180);

    let x = 0;
    let y = 0;
    let alt = 1500;
    let t = 0;

    for (let step = 0; step < 60; step += 1) {
      seconds.push(t);
      longitudes.push(baseLng + x / mPerDegLng);
      latitudes.push(baseLat + y / mPerDegLat);
      altitudes.push(alt);
      y += 10;
      alt -= 1;
      t += 1;
    }

    const radiusM = 45;
    const centerStartX = x;
    const centerStartY = y;
    for (let step = 0; step < 144; step += 1) {
      const angle = (step / 24) * Math.PI * 2;
      const cx = centerStartX + step * 4;
      const cy = centerStartY;
      x = cx + Math.sin(angle) * radiusM;
      y = cy + Math.cos(angle) * radiusM;
      alt += 2.5;
      seconds.push(t);
      longitudes.push(baseLng + x / mPerDegLng);
      latitudes.push(baseLat + y / mPerDegLat);
      altitudes.push(alt);
      t += 1;
    }

    for (let step = 0; step < 60; step += 1) {
      y += 10;
      alt -= 1;
      seconds.push(t);
      longitudes.push(baseLng + x / mPerDegLng);
      latitudes.push(baseLat + y / mPerDegLat);
      altitudes.push(alt);
      t += 1;
    }

    const thermalTrack: FlightTrackFile = {
      version: 2,
      id: "f-thermal",
      startMs,
      seconds,
      longitudes,
      latitudes,
      altitudes,
      altitudesBaro: null,
      wind: {
        seconds: [20, 120, 220],
        fromDeg: [270, 275, 265],
        speedKmh: [14, 15, 13],
      },
    };

    const rawAnalysis = analyzeFlight(thermalTrack);
    expect(rawAnalysis.circling.length).toBeGreaterThan(0);
    expect(rawAnalysis.climbs.length).toBeGreaterThan(0);
    expect(rawAnalysis.climbs[0].circles.length).toBeGreaterThanOrEqual(4);
    expect(rawAnalysis.climbs[0].wind).not.toBeNull();
    expect(rawAnalysis.glides.length).toBeGreaterThan(0);

    expect(shiftFlightAnalysis(rawAnalysis, 0)).toBe(rawAnalysis);

    const offsetMs = -86_400_000 * 3 + 123_000;
    const shifted = shiftFlightAnalysis(rawAnalysis, offsetMs);
    const reanalyzed = analyzeFlight(alignTrackFile(thermalTrack, offsetMs));

    expect(shifted).toEqual(reanalyzed);

    const midClimbRealMs = (rawAnalysis.climbs[0].startMs + rawAnalysis.climbs[0].endMs) / 2;
    const midClimbSceneMs = toSceneMs(midClimbRealMs, offsetMs);
    expect(circlingAt(shifted, midClimbSceneMs)).toBe(true);
    expect(windBy(shifted, midClimbSceneMs)?.speedKmh).toBeCloseTo(
      windBy(rawAnalysis, midClimbRealMs)?.speedKmh ?? -1,
      5,
    );
  });
});
