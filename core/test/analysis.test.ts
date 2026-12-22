import { describe, expect, it } from "vitest";
import {
  analyzeFlight,
  circlingAt,
  computeAglSeries,
  computeGlideStats,
  computeSmoothedVario,
  computeTrackDistanceKm,
  driftWind,
  extractFlightHighlights,
  windBy,
} from "../src/analysis.js";
import { METERS_PER_DEGREE_LATITUDE, metersPerDegreeLongitude } from "../src/geo.js";
import type { FlightTrackFile } from "../src/types.js";

const LATITUDE = 49.3;
const EAST = metersPerDegreeLongitude(LATITUDE);

type Fix = { x: number; y: number; altitude: number };

// A synthetic flight, one fix a second, built leg by leg in local metres.
function flight(build: (fly: (fix: Fix) => void) => void): FlightTrackFile {
  const fixes: Fix[] = [];
  build((fix) => fixes.push(fix));
  return {
    altitudes: fixes.map((fix) => fix.altitude),
    altitudesBaro: null,
    id: "test",
    latitudes: fixes.map((fix) => LATITUDE + fix.y / METERS_PER_DEGREE_LATITUDE),
    longitudes: fixes.map((fix) => -117.3 + fix.x / EAST),
    seconds: fixes.map((_, index) => index),
    startMs: Date.UTC(2026, 6, 21, 19),
    version: 1,
  };
}

// Straight north at 10 m/s losing 1 m/s, then circling right (20 s a turn,
// radius 30 m) climbing 2 m/s while drifting east at 4 m/s, then gliding north.
function glideClimbGlide(circlingS = 200) {
  return flight((fly) => {
    let x = 0;
    let y = 0;
    let altitude = 2000;
    for (let t = 0; t < 120; t += 1) {
      y += 10;
      altitude -= 1;
      fly({ altitude, x, y });
    }
    const centreX = x + 30;
    const centreY = y;
    for (let t = 0; t < circlingS; t += 1) {
      const angle = Math.PI + (2 * Math.PI * t) / 20;
      fly({
        altitude: altitude + 2 * t,
        x: centreX + 4 * t + 30 * Math.cos(angle),
        y: centreY - 30 * Math.sin(angle),
      });
    }
    altitude += 2 * circlingS;
    x = centreX + 4 * circlingS - 30;
    for (let t = 0; t < 120; t += 1) {
      y += 10;
      altitude -= 1.25;
      fly({ altitude, x, y });
    }
  });
}

describe("analyzeFlight", () => {
  const file = glideClimbGlide();
  const analysis = analyzeFlight(file);

  it("finds the climb and what it gave", () => {
    expect(analysis.climbs).toHaveLength(1);
    const [climb] = analysis.climbs;
    expect(climb.startMs - file.startMs).toBeLessThan((120 + 25) * 1000);
    expect(climb.gainM).toBeGreaterThan(330);
    expect(climb.averageMs).toBeCloseTo(2, 1);
    expect(climb.circles.length).toBeGreaterThanOrEqual(8);
  });

  it("measures the wind from the thermal's drift", () => {
    const wind = analysis.climbs[0].wind!;
    // Drifting east at 4 m/s: a 14.4 km/h wind from the west.
    expect(wind.speedKmh).toBeCloseTo(14.4, 0);
    expect(Math.abs(wind.fromDeg - 270)).toBeLessThan(5);
    const reading = windBy(analysis, analysis.climbs[0].topMs + 1)!;
    expect(reading.speedKmh).toBeCloseTo(wind.speedKmh, 6);
    expect(reading.fromDeg).toBeCloseTo(wind.fromDeg, 6);
    expect(reading.steady).toBe(true);
    expect(windBy(analysis, analysis.climbs[0].startMs)).toBeNull();
  });

  it("blends the recent climbs' winds, and calls it variable when they disagree", () => {
    const climb = (fromDeg: number, speedKmh: number, minute: number, circles = 4) => ({
      ...analysis.climbs[0],
      circles: analysis.climbs[0].circles.slice(0, circles),
      wind: { altitudeM: 2000, fromDeg, speedKmh, timeMs: minute * 60_000 },
    });
    const blend = (...climbs: ReturnType<typeof climb>[]) =>
      windBy({ ...analysis, climbs }, 90 * 60_000)!;

    const agreeing = blend(climb(260, 10, 50), climb(280, 10, 60));
    expect(agreeing.fromDeg).toBeCloseTo(270, 6);
    expect(agreeing.speedKmh).toBeLessThan(10);
    expect(agreeing.speedKmh).toBeGreaterThan(9.8);
    expect(agreeing.steady).toBe(true);

    expect(blend(climb(260, 10, 50, 8), climb(280, 10, 60, 2)).fromDeg).toBeLessThan(270);

    const opposed = blend(climb(90, 8, 50), climb(270, 8, 60));
    expect(opposed.steady).toBe(false);

    expect(blend(climb(90, 8, 10), climb(270, 8, 60)).fromDeg).toBeCloseTo(270, 6);
  });

  it("takes the instrument's logged wind while it is fresh, then the drift", () => {
    const withLogged = {
      ...analysis,
      loggedWind: { fromDeg: [200, 210], seconds: [60, 120], speedKmh: [6, 7], startMs: 0 },
    };
    expect(windBy(withLogged, 30_000)).toBeNull();
    expect(windBy(withLogged, 90_000)).toMatchObject({
      fromDeg: 200,
      source: "instrument",
      speedKmh: 6,
      steady: true,
    });
    expect(windBy(withLogged, 125_000)).toMatchObject({ fromDeg: 210, source: "instrument" });
    const later = analysis.climbs[0].topMs + 1;
    expect(later).toBeGreaterThan(120_000 + 5 * 60_000);
    expect(windBy(withLogged, later)).toMatchObject({ source: "drift" });
  });

  it("rates the glides either side by distance over height lost and aggregates stats", () => {
    expect(analysis.glides).toHaveLength(2);
    const [before, after] = analysis.glides;
    expect(before.ratio).toBeCloseTo(10, 0);
    expect(after.ratio).toBeCloseTo(8, 0);
    expect(before.speedKmh).toBeCloseTo(36, 0);

    const stats = computeGlideStats(analysis, file);
    expect(stats.thermalCount).toBe(1);
    expect(stats.glideCount).toBe(2);
    expect(stats.bestGlideRatio).toBeGreaterThan(9);
    expect(stats.circlingFraction).toBeGreaterThan(0.3);
    expect(computeTrackDistanceKm(file)).toBeGreaterThan(4);

    const { highlights, maxClimbMs } = extractFlightHighlights(file);
    expect(highlights.some((h) => h.kind === "best-climb")).toBe(true);
    expect(highlights.some((h) => h.kind === "max-altitude")).toBe(true);
    expect(maxClimbMs).toBeCloseTo(2, 0);
  });

  it("answers whether the pilot is circling at a moment", () => {
    const [climb] = analysis.climbs;
    const middle = (climb.startMs + climb.topMs) / 2;
    expect(circlingAt(analysis, middle)).toBe(true);
    expect(circlingAt(analysis, file.startMs + 30_000)).toBe(false);
  });

  it("does not call a short wiggle a climb", () => {
    const short = analyzeFlight(glideClimbGlide(25));
    expect(short.climbs).toHaveLength(0);
  });

  it("holds height: no glide ratio when nothing was lost", () => {
    const level = analyzeFlight(
      flight((fly) => {
        for (let t = 0; t < 200; t += 1) fly({ altitude: 1500, x: 0, y: t * 10 });
      }),
    );
    expect(level.glides).toHaveLength(1);
    expect(level.glides[0].ratio).toBeNull();
  });

  it("prefers barometric altitude over noisy GPS altitude for vario smoothing and computes AGL", () => {
    const seconds = Array.from({ length: 30 }, (_, i) => i * 2);
    const track: FlightTrackFile = {
      version: 2,
      id: "baro-pref",
      startMs: Date.UTC(2027, 6, 1, 18, 0, 0),
      seconds,
      longitudes: seconds.map(() => -109.5),
      latitudes: seconds.map(() => 51.5),
      altitudes: seconds.map((_, i) => 1500 + (i % 2 === 0 ? 10 : -10)),
      altitudesBaro: seconds.map((s) => 1480 + s * 2),
    };

    const vario = computeSmoothedVario(track, 5);
    expect(vario[15]).toBeCloseTo(2.0, 2);

    const agl = computeAglSeries(
      track.altitudes,
      seconds.map(() => 680),
    );
    expect(agl[0]).toBe(830);
    expect(agl[1]).toBe(810);
  });
});

describe("driftWind", () => {
  it("needs several circles before it will call the wind", () => {
    const circle = (seconds: number) => ({
      altitudeM: 1000,
      lngLat: [-117.3, LATITUDE] as [number, number],
      timeMs: seconds * 1000,
    });
    expect(driftWind([circle(0), circle(20)])).toBeNull();
  });
});
