import { degreesToRadians } from "@azohra/meteo.core";
import { describe, expect, it } from "vitest";
import { computeGhostDelta, createReplay, ghostTrackToReplayEntry } from "../src/engine.js";
import { haversineDistanceKm, KM_PER_DEGREE_LATITUDE } from "../src/geo.js";
import type { FlightBounds, FlightSummary, FlightTrackFile, GhostTrackMeta } from "../src/types.js";

const START_MS = 1_000_000;

type Fix = [seconds: number, lng: number, lat: number, alt: number];

function trackFile(
  id: string,
  startMs: number,
  fixes: Fix[],
  altitudesBaro: number[] | null = null,
): FlightTrackFile {
  return {
    version: 1,
    id,
    startMs,
    seconds: fixes.map((fix) => fix[0]),
    longitudes: fixes.map((fix) => fix[1]),
    latitudes: fixes.map((fix) => fix[2]),
    altitudes: fixes.map((fix) => fix[3]),
    altitudesBaro,
  };
}

function summaryFor(file: FlightTrackFile): FlightSummary {
  const bounds: FlightBounds = [
    Math.min(...file.longitudes),
    Math.min(...file.latitudes),
    Math.max(...file.longitudes),
    Math.max(...file.latitudes),
  ];
  return {
    id: file.id,
    pilotId: `pilot-${file.id}`,
    pilotName: "Test Pilot",
    title: null,
    wing: null,
    notes: null,
    flightDate: "2026-08-17",
    siteId: null,
    siteName: null,
    regionName: null,
    startMs: file.startMs,
    endMs: file.startMs + file.seconds.at(-1)! * 1000,
    durationSeconds: file.seconds.at(-1)! - file.seconds[0],
    trackKm: 0,
    xcKm: null,
    xcPoints: null,
    xcRouteType: null,
    maxAltitudeM: Math.max(...file.altitudes),
    maxClimbMs: 0,
    maxSinkMs: 0,
    maxSpeedKmh: 0,
    bounds,
    highlights: [],
    isOwn: true,
  };
}

function sceneFor(...files: FlightTrackFile[]) {
  return createReplay(files.map((file) => ({ summary: summaryFor(file), file })));
}

// Eastbound at lat 49, one fix every 5 s, climbing 1 m/s.
const eastbound = trackFile("east", START_MS, [
  [0, -117.4, 49, 1000],
  [5, -117.3995, 49, 1005],
  [10, -117.399, 49, 1010],
  [15, -117.3985, 49, 1015],
  [20, -117.398, 49, 1020],
]);

describe("createReplay frames", () => {
  it("returns exact values at fixes and lerps at midpoints", () => {
    const scene = sceneFor(eastbound);
    const atFix = scene.frameAt("east", START_MS + 10_000);
    expect(atFix.lngLat[0]).toBeCloseTo(-117.399, 10);
    expect(atFix.lngLat[1]).toBeCloseTo(49, 10);
    expect(atFix.altitudeM).toBeCloseTo(1010, 10);
    expect(atFix.airborne).toBe(true);

    const mid = scene.frameAt("east", START_MS + 12_500);
    expect(mid.lngLat[0]).toBeCloseTo(-117.39875, 10);
    expect(mid.altitudeM).toBeCloseTo(1012.5, 10);
  });

  it("derives constant speed, vario, and an eastward heading", () => {
    const scene = sceneFor(eastbound);
    const segmentKmh =
      (haversineDistanceKm(
        { longitude: -117.4, latitude: 49 },
        { longitude: -117.3995, latitude: 49 },
      ) /
        5) *
      3600;
    const frame = scene.frameAt("east", START_MS + 10_000);
    expect(frame.speedKmh).toBeCloseTo(segmentKmh, 4);
    expect(frame.varioMs).toBeCloseTo(1, 6);
    expect(frame.headingDeg).toBeCloseTo(90, 1);
  });

  it("clamps outside the track with airborne false and pinned position", () => {
    const scene = sceneFor(eastbound);
    const before = scene.frameAt("east", START_MS - 5_000);
    expect(before.airborne).toBe(false);
    expect(before.lngLat).toEqual([-117.4, 49]);
    expect(before.trackFraction).toBe(0);

    const after = scene.frameAt("east", START_MS + 60_000);
    expect(after.airborne).toBe(false);
    expect(after.lngLat).toEqual([-117.398, 49]);
    expect(after.altitudeM).toBe(1020);
    expect(after.trackFraction).toBe(1);

    expect(scene.frameAt("east", START_MS).airborne).toBe(true);
    expect(scene.frameAt("east", START_MS + 20_000).airborne).toBe(true);
  });

  it("gives identical frames for monotonic advance and random seeks", () => {
    const wobble = () =>
      trackFile(
        "wobble",
        START_MS,
        Array.from({ length: 200 }, (_, index): Fix => [
          index,
          -117.4 + index * 0.0002 + Math.sin(index / 7) * 0.0003,
          49 + Math.cos(index / 11) * 0.0002,
          1000 + Math.sin(index / 5) * 30,
        ]),
      );
    const monotonic = sceneFor(wobble());
    const random = sceneFor(wobble());
    const times = Array.from({ length: 60 }, (_, index) => START_MS + index * 3210.7);
    const shuffled = [...times].sort((first, second) => Math.sin(first) - Math.sin(second));

    const randomFrames = new Map(shuffled.map((tMs) => [tMs, random.frameAt("wobble", tMs)]));
    for (const tMs of times) {
      expect(randomFrames.get(tMs)).toEqual(monotonic.frameAt("wobble", tMs));
    }
  });

  it("interpolates heading across north by the shortest arc", () => {
    const fixes: Fix[] = [];
    let lng = -117.4;
    let lat = 49;
    for (let index = 0; index < 8; index += 1) {
      fixes.push([index * 10, lng, lat, 1000]);
      const bearing = degreesToRadians(index < 4 ? 350 : 10);
      lat += 0.001 * Math.cos(bearing);
      lng += (0.001 * Math.sin(bearing)) / Math.cos(degreesToRadians(lat));
    }
    const scene = sceneFor(trackFile("turn", START_MS, fixes));
    for (let tMs = START_MS + 25_000; tMs <= START_MS + 55_000; tMs += 1_000) {
      const { headingDeg } = scene.frameAt("turn", tMs);
      const distanceFromNorth = Math.min(headingDeg, 360 - headingDeg);
      expect(distanceFromNorth).toBeLessThan(25);
    }
  });

  it("prefers baro altitudes for vario but keeps GPS geometry", () => {
    const fixes: Fix[] = [0, 5, 10, 15, 20].map((s) => [s, -117.4 + s * 0.0001, 49, 1000 + s]);
    const baro = fixes.map(([s]) => 500 + s * 2);
    const withBaro = sceneFor(trackFile("baro", START_MS, fixes, baro));
    const gpsOnly = sceneFor(trackFile("baro", START_MS, fixes));

    const baroFrame = withBaro.frameAt("baro", START_MS + 10_000);
    expect(baroFrame.varioMs).toBeCloseTo(2, 6);
    expect(baroFrame.altitudeM).toBeCloseTo(1010, 6);
    expect(gpsOnly.frameAt("baro", START_MS + 10_000).varioMs).toBeCloseTo(1, 6);
  });

  it("maps trackFraction by cumulative distance, not fix index", () => {
    const lngPerKm = 1 / (KM_PER_DEGREE_LATITUDE * Math.cos(degreesToRadians(49)));
    const scene = sceneFor(
      trackFile("uneven", START_MS, [
        [0, -117.4, 49, 1000],
        [10, -117.4 + 0.1 * lngPerKm, 49, 1000],
        [20, -117.4 + 0.4 * lngPerKm, 49, 1000],
      ]),
    );
    expect(scene.frameAt("uneven", START_MS + 10_000).trackFraction).toBeCloseTo(0.25, 3);
    expect(scene.frameAt("uneven", START_MS + 15_000).trackFraction).toBeCloseTo(0.625, 3);
  });
});

describe("createReplay multi-track and ghost racing", () => {
  const early = eastbound;
  const late = trackFile("late", START_MS + 60_000, [
    [0, -117.5, 49.1, 1200],
    [15, -117.499, 49.101, 1210],
    [30, -117.498, 49.102, 1220],
  ]);

  it("spans the union of track times", () => {
    const scene = sceneFor(early, late);
    expect(scene.startMs).toBe(START_MS);
    expect(scene.endMs).toBe(START_MS + 90_000);
    expect(scene.pilots.map(({ flightId }) => flightId)).toEqual(["east", "late"]);

    const lateAtSceneStart = scene.frameAt("late", scene.startMs);
    expect(lateAtSceneStart.airborne).toBe(false);
    expect(lateAtSceneStart.lngLat).toEqual([-117.5, 49.1]);
    expect(scene.frameAt("east", scene.endMs).airborne).toBe(false);
  });

  it("builds paths as xyz triplets with scene-relative times", () => {
    const scene = sceneFor(early, late);
    const path = scene.pathFor("late");
    expect(path.positions).toHaveLength(9);
    expect(path.timesMs).toHaveLength(3);
    expect([...path.timesMs]).toEqual([60_000, 75_000, 90_000]);
    expect(Array.from(path.positions.slice(3, 6))).toEqual([-117.499, 49.101, 1210]);
    expect(scene.pathFor("east").timesMs[0]).toBe(0);
  });

  it("computes real-time ghost race deltas between hero and ghost tracks", () => {
    const hero = trackFile(
      "hero",
      START_MS,
      Array.from({ length: 60 }, (_, i): Fix => [i * 10, -109.5 + i * 0.004, 51.5, 2100 + i * 2]),
    );
    const ghostTrack = trackFile(
      "ghost",
      START_MS,
      Array.from({ length: 60 }, (_, i): Fix => [i * 10, -109.5 + i * 0.003, 51.5, 1900 + i * 2]),
    );
    const ghostMeta: GhostTrackMeta = {
      id: "ghost-1",
      label: "Record Ghost",
      pilotName: "Ghost Pilot",
      track: ghostTrack,
    };
    const replay = createReplay([
      { summary: summaryFor(hero), file: hero },
      ghostTrackToReplayEntry(ghostMeta),
    ]);

    const delta = computeGhostDelta(replay, "hero", "ghost-1", START_MS + 300_000, ghostMeta.label);
    expect(delta.deltaKm).toBeGreaterThan(1.5);
    expect(delta.deltaAltM).toBeCloseTo(200, 0);
    expect(delta.ghostAirborne).toBe(true);
    expect(delta.label).toBe("Record Ghost");
  });

  it("unions bounds over all tracks", () => {
    const scene = sceneFor(early, late);
    expect(scene.bounds()).toEqual([-117.5, 49, -117.398, 49.102]);
  });

  it("throws on unknown flight ids and empty scenes", () => {
    const scene = sceneFor(early);
    expect(() => scene.frameAt("nope", START_MS)).toThrow(/unknown flight id/i);
    expect(() => scene.pathFor("nope")).toThrow(/unknown flight id/i);
    expect(() => createReplay([])).toThrow();
  });
});
