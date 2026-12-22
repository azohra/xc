import { describe, expect, it } from "vitest";
import { simplifyTrackLine } from "../src/simplify.js";
import { solarDayUtc, solarElevationDeg } from "../src/sun.js";
import type { FlightTrackFile } from "../src/types.js";
import { flightTrackFileSchema } from "../src/validation.js";
import { extractXcRouteOverlay, solveXContest, solveXcRoutes } from "../src/xc-route-solver.js";

const START_MS = Date.UTC(2027, 5, 21, 18, 0, 0);
const FIX_INTERVAL_S = 30;
const SAMPLES_PER_LEG = 40;

/** A triangle flown at one fix every 30 s, on IGC's 1/60000 degree grid. */
function buildTriangleTrack(gapDegreesLon: number): FlightTrackFile {
  const vertices: [number, number][] = [
    [50.3, -122.8],
    [50.38, -122.8],
    [50.34, -122.68],
    [50.3, -122.8 + gapDegreesLon],
  ];
  const onGrid = (degrees: number) => Math.round(degrees * 60_000) / 60_000;
  const fixes: [number, number][] = [];
  for (let leg = 0; leg < vertices.length - 1; leg += 1) {
    const [lat0, lon0] = vertices[leg];
    const [lat1, lon1] = vertices[leg + 1];
    for (let sample = 0; sample < SAMPLES_PER_LEG; sample += 1) {
      const f = sample / SAMPLES_PER_LEG;
      fixes.push([lat0 + (lat1 - lat0) * f, lon0 + (lon1 - lon0) * f]);
    }
  }
  fixes.push(vertices[vertices.length - 1]);
  return {
    version: 2,
    id: "triangle",
    startMs: START_MS,
    seconds: fixes.map((_, index) => index * FIX_INTERVAL_S),
    latitudes: fixes.map(([lat]) => onGrid(lat)),
    longitudes: fixes.map(([, lon]) => onGrid(lon)),
    altitudes: fixes.map((_, index) => 1800 + (index % 40) * 10),
    altitudesBaro: fixes.map((_, index) => 1780 + (index % 40) * 10),
    wind: null,
  };
}

/** Writes the same fixes as IGC B-records. */
function toIgc(track: FlightTrackFile): string {
  const pad = (value: number, width: number) => String(value).padStart(width, "0");
  const coordinate = (degrees: number, width: number, hemispheres: string) => {
    const total = Math.round(Math.abs(degrees) * 60_000);
    return `${pad(Math.floor(total / 60_000), width)}${pad(total % 60_000, 5)}${hemispheres[degrees < 0 ? 1 : 0]}`;
  };
  const records = track.seconds.map((second, index) => {
    const time = new Date(track.startMs + second * 1000).toISOString().slice(11, 19);
    return [
      "B",
      time.replaceAll(":", ""),
      coordinate(track.latitudes[index], 2, "NS"),
      coordinate(track.longitudes[index], 3, "EW"),
      "A",
      pad(track.altitudesBaro![index], 5),
      pad(track.altitudes[index], 5),
    ].join("");
  });
  return ["AXCT009", "HFDTE210627", ...records].join("\n");
}

describe("validation schemas", () => {
  it("validates columnar FlightTrackFile alignment and monotonic seconds", () => {
    const valid = flightTrackFileSchema.safeParse({
      version: 2,
      id: "flight-1",
      startMs: Date.UTC(2027, 5, 21, 18, 0, 0),
      seconds: [0, 10, 20],
      longitudes: [-109.4, -109.39, -109.38],
      latitudes: [51.4, 51.41, 51.42],
      altitudes: [1200, 1250, 1300],
      altitudesBaro: [1190, 1240, 1290],
      wind: null,
    });
    expect(valid.success).toBe(true);

    const nonMonotonic = flightTrackFileSchema.safeParse({
      version: 2,
      id: "flight-bad",
      startMs: 1_000,
      seconds: [0, 10, 10],
      longitudes: [-109.4, -109.39, -109.38],
      latitudes: [51.4, 51.41, 51.42],
      altitudes: [1200, 1250, 1300],
      altitudesBaro: null,
    });
    expect(nonMonotonic.success).toBe(false);
  });
});

describe("NOAA solar helpers and XContest route scoring", () => {
  it("computes consistent solar elevation and western evening dusk crossing 00:00Z", () => {
    const noonSk = Date.UTC(2027, 5, 21, 19, 0, 0);
    const elev = solarElevationDeg(51.47, -109.42, noonSk);
    expect(elev).toBeGreaterThan(55);

    const day = solarDayUtc(51.47, -109.42, noonSk);
    expect(day.civilDuskMs).not.toBeNull();
    expect(day.civilDuskMs!).toBeGreaterThan(noonSk);
    expect(day.daylightHours).toBeGreaterThan(16);
  });

  it("solves closed vs open FAI triangles with 400 m HPAC/FAI closure checks", () => {
    const closedIgc = toIgc(buildTriangleTrack(0.001)); // ~70 m closing gap
    const solved = solveXcRoutes("tri-closed", closedIgc, { trim: false });
    expect(solved.best).not.toBeNull();
    expect(solved.faiTriangle).not.toBeNull();
    expect(solved.faiTriangle!.fai400mClosed).toBe(true);

    const openOverlay = extractXcRouteOverlay("tri-closed", closedIgc, { trim: false });
    expect(openOverlay).not.toBeNull();
    expect(openOverlay!.legs.length).toBeGreaterThanOrEqual(3);
  });
});

describe("scoring inputs and time windows", () => {
  const track = buildTriangleTrack(0.001);
  const igc = toIgc(track);
  // Ends halfway along the second leg, so the open route still has a turn to find.
  const cutoff = 60;
  const cutoffMs = START_MS + track.seconds[cutoff] * 1000;

  it("scores a FlightTrackFile the same as the IGC text it came from", () => {
    for (const trim of [true, false]) {
      expect(solveXcRoutes("f", track, { trim })).toEqual(solveXcRoutes("f", igc, { trim }));
    }
    expect(extractXcRouteOverlay("f", track)).toEqual(extractXcRouteOverlay("f", igc));
    expect(solveXContest(track)?.score).toBe(solveXContest(igc)?.score);
  });

  it("falls back to GNSS altitude when the track has no pressure channel", () => {
    const solved = extractXcRouteOverlay("f", { ...track, altitudesBaro: null });
    expect(solved?.points).toBe(extractXcRouteOverlay("f", track)?.points);
  });

  it.each([
    ["IGC text", igc],
    ["FlightTrackFile", track],
  ])("scores only the fixes inside an inclusive window of %s", (_, input) => {
    const head: FlightTrackFile = {
      ...track,
      seconds: track.seconds.slice(0, cutoff + 1),
      latitudes: track.latitudes.slice(0, cutoff + 1),
      longitudes: track.longitudes.slice(0, cutoff + 1),
      altitudes: track.altitudes.slice(0, cutoff + 1),
      altitudesBaro: track.altitudesBaro!.slice(0, cutoff + 1),
    };
    const windowed = solveXcRoutes("f", input, { trim: false, endMs: cutoffMs });
    expect(windowed).toEqual(solveXcRoutes("f", head, { trim: false }));
    expect(windowed.best!.points).toBeLessThan(
      extractXcRouteOverlay("f", input, { trim: false })!.points,
    );
    expect(extractXcRouteOverlay("f", input, { trim: false, endMs: cutoffMs })).toEqual(
      windowed.best,
    );

    const startMs = START_MS + track.seconds[20] * 1000;
    const fixes = solveXContest(input, { trim: false, startMs, endMs: cutoffMs })!.opt.flight.fixes;
    expect(fixes).toHaveLength(cutoff - 20 + 1);
    expect(fixes[0].timestamp).toBe(startMs);
    expect(fixes.at(-1)!.timestamp).toBe(cutoffMs);
  });

  it.each([
    ["IGC text", igc],
    ["FlightTrackFile", track],
  ])("returns empty results for windows of %s too short to score", (_, input) => {
    const fourFixes = { endMs: START_MS + track.seconds[3] * 1000 };
    expect(solveXContest(input, fourFixes)).toBeUndefined();
    expect(extractXcRouteOverlay("f", input, fourFixes)).toBeNull();
    const routes = solveXcRoutes("f", input, fourFixes);
    expect(routes).toEqual({
      best: null,
      openDistanceKm: expect.any(Number),
      free3Tp: null,
      flatTriangle: null,
      faiTriangle: null,
    });
    expect(routes.openDistanceKm).toBeGreaterThan(0);
    expect(solveXcRoutes("f", input, { startMs: cutoffMs, endMs: START_MS }).openDistanceKm).toBe(
      0,
    );
    expect(
      solveXContest(input, { trim: false, endMs: START_MS + track.seconds[4] * 1000 }),
    ).toBeDefined();
  });

  it("does not count repeated or invalid fixes toward the scoring minimum", () => {
    const [header, date, ...records] = igc.split("\n");
    const four = records.slice(0, 4);
    const repeated = [header, date, ...four, four[3], four[3]].join("\n");
    expect(solveXContest(repeated)).toBeUndefined();
    const invalid = records.slice(4, 8).map((line) => line.replace("WA", "WV"));
    expect(solveXContest([header, date, ...four, ...invalid].join("\n"))).toBeUndefined();
  });
});

describe("simplifyTrackLine", () => {
  const line = (points: [number, number][]) => ({
    longitudes: points.map(([lon]) => lon),
    latitudes: points.map(([, lat]) => lat),
  });

  it("keeps the turnpoints and exact endpoints of a flown triangle", () => {
    const track = buildTriangleTrack(0.001);
    const at = (index: number) => [track.longitudes[index], track.latitudes[index]];
    expect(simplifyTrackLine(track)).toEqual([
      at(0),
      at(SAMPLES_PER_LEG),
      at(SAMPLES_PER_LEG * 2),
      at(track.seconds.length - 1),
    ]);
  });

  it("drops deviations under the tolerance and keeps those over it", () => {
    const bump = (km: number) =>
      line([
        [-115, 51],
        [-114.95, 51 + km / 111.195],
        [-114.9, 51],
      ]);
    expect(simplifyTrackLine(bump(0.07))).toHaveLength(2);
    expect(simplifyTrackLine(bump(0.09))).toHaveLength(3);
    expect(simplifyTrackLine(bump(0.09), { toleranceKm: 0.1 })).toHaveLength(2);
  });

  it("measures east-west deviations in km at the track's latitude", () => {
    const east = 0.0015; // 167 m at the equator, 57 m at 70 degrees north
    const bump = (lat: number) =>
      line([
        [10, lat],
        [10 + east, lat + 0.05],
        [10, lat + 0.1],
      ]);
    expect(simplifyTrackLine(bump(0))).toHaveLength(3);
    expect(simplifyTrackLine(bump(70))).toHaveLength(2);
  });

  it("never exceeds maxPoints and keeps the largest deviations", () => {
    const peaks = [1, 6, 2, 9, 3, 7, 1.5, 8, 2.5];
    const points: [number, number][] = [[-115, 51]];
    peaks.forEach((km, index) => {
      points.push([-115 + (index * 2 + 1) * 0.1, 51 + km / 111.195]);
      points.push([-115 + (index * 2 + 2) * 0.1, 51]);
    });
    const track = line(points);
    const full = simplifyTrackLine(track);
    expect(full).toHaveLength(points.length);
    for (let maxPoints = 2; maxPoints <= points.length; maxPoints += 1) {
      const capped = simplifyTrackLine(track, { maxPoints });
      expect(capped.length).toBeLessThanOrEqual(maxPoints);
      expect(capped[0]).toEqual(points[0]);
      expect(capped.at(-1)).toEqual(points.at(-1));
      if (maxPoints >= 3) expect(capped).toContainEqual(points[7]);
    }
    expect(simplifyTrackLine(track, { maxPoints: points.length })).toEqual(full);
  });

  it("caps a dense circling track without losing its extent", () => {
    const count = 20_000;
    const points = Array.from({ length: count }, (_, index): [number, number] => [
      -115 + (index / count) * 0.8 + 0.003 * Math.cos(index / 4),
      51 + 0.2 * Math.sin((index / count) * Math.PI) + 0.002 * Math.sin(index / 4),
    ]);
    expect(simplifyTrackLine(line(points)).length).toBeGreaterThan(100);
    const capped = simplifyTrackLine(line(points), { maxPoints: 100 });
    expect(capped.length).toBeLessThanOrEqual(100);
    expect(capped.length).toBeGreaterThan(50);
    expect(Math.max(...capped.map(([, lat]) => lat))).toBeGreaterThan(51.19);
  });

  it("keeps the far point of a circuit that closes exactly on its start", () => {
    const home: [number, number] = [-115, 51];
    const far: [number, number] = [-114.5, 51.2];
    const simplified = simplifyTrackLine(line([home, [-114.75, 51.1], far, [-114.75, 51.1], home]));
    expect(simplified).toEqual([home, far, home]);
  });

  it("handles empty, tiny, identical, and collinear tracks", () => {
    const a: [number, number] = [-115, 51];
    const b: [number, number] = [-114.9, 51];
    expect(simplifyTrackLine(line([]))).toEqual([]);
    expect(simplifyTrackLine(line([a]), { maxPoints: 2 })).toEqual([a]);
    expect(simplifyTrackLine(line([a, b]), { maxPoints: 2 })).toEqual([a, b]);
    expect(simplifyTrackLine(line([a, a, a, a]), { toleranceKm: 0, maxPoints: 2 })).toEqual([a, a]);
    expect(simplifyTrackLine(line([a, [-114.97, 51], [-114.93, 51], b]))).toEqual([a, b]);
  });

  it("stays under maxPoints when every deviation is equal", () => {
    const zigzag = Array.from({ length: 41 }, (_, index): [number, number] => [
      -115 + index * 0.01,
      index % 2 === 0 ? 0 : 0.05,
    ]);
    const capped = simplifyTrackLine(line(zigzag), { maxPoints: 10 });
    expect(capped.length).toBeLessThanOrEqual(10);
    expect(capped[0]).toEqual(zigzag[0]);
    expect(capped.at(-1)).toEqual(zigzag.at(-1));
  });
});
