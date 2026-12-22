import { normalizeDegrees } from "@azohra/meteo.core";
import { forEachWindow, summarizeFlightTrack } from "./analysis.js";
import { bearingDegrees, haversineDistanceKm, shortestArcDelta } from "./geo.js";
import { lerp } from "./math.js";
import type {
  FlightBounds,
  FlightSummary,
  FlightTrackFile,
  GhostDelta,
  GhostTrackMeta,
  PilotFrame,
} from "./types.js";

export type ReplayPilot = { flightId: string; summary: FlightSummary; isGhost?: boolean };

export type TrackPath = {
  // xyz triplets [lng, lat, altMeters]
  positions: Float64Array;
  // per-fix time, ms since scene start — ready for GPU time filtering
  timesMs: Float64Array;
  // per-fix smoothed climb/sink rate (m/s) — ready for vario track coloring
  varioMs: Float64Array;
};

export type ReplayEntry = {
  summary: FlightSummary;
  file: FlightTrackFile;
  isGhost?: boolean;
};

export type Replay = {
  startMs: number;
  endMs: number;
  pilots: ReplayPilot[];
  // tMs is absolute epoch ms, the same axis as startMs/endMs. Clamped at the
  // track edges; throws on an unknown flight id.
  frameAt(flightId: string, tMs: number): PilotFrame;
  // Interpolated cumulative distance along track (km) at tMs.
  distanceAt(flightId: string, tMs: number): number;
  pathFor(flightId: string): TrackPath;
  bounds(): FlightBounds;
};

const SPEED_HALF_WINDOW_S = 4;
const VARIO_HALF_WINDOW_S = 5;
const HEADING_HALF_WINDOW_S = 3;
const TURN_HALF_WINDOW_S = 2;

type Track = {
  summary: FlightSummary;
  path: TrackPath;
  cumulativeKm: Float64Array;
  totalKm: number;
  speedKmh: Float64Array;
  varioMs: Float64Array;
  // Unwrapped: adjacent values differ by the shortest arc, so plain lerp is
  // shortest-arc interpolation.
  headingDeg: Float64Array;
  // Degrees a second, clockwise positive: how fast the heading swings.
  turnRateDegS: Float64Array;
  cursor: number;
};

export function ghostTrackToReplayEntry(ghost: GhostTrackMeta): ReplayEntry {
  const summary =
    ghost.summary ??
    summarizeFlightTrack(ghost.track, {
      pilotName: ghost.pilotName,
      wing: ghost.wing ?? null,
      title: ghost.label,
      flightDate: ghost.date ?? undefined,
    });
  return {
    summary: { ...summary, id: ghost.id },
    file: { ...ghost.track, id: ghost.id },
    isGhost: true,
  };
}

export function createReplay(entries: readonly ReplayEntry[]): Replay {
  if (entries.length === 0) throw new Error("Replay needs at least one track");

  const tracks = new Map<string, Track>();
  for (const { summary, file } of entries) {
    if (file.seconds.length === 0) {
      throw new Error(`Track ${summary.id} contains no fixes`);
    }
    tracks.set(summary.id, buildTrack(summary, file));
  }

  const startMs = Math.min(...entries.map(({ file }) => file.startMs + file.seconds[0] * 1000));
  const endMs = Math.max(...entries.map(({ file }) => file.startMs + file.seconds.at(-1)! * 1000));
  // Track times were built absolute; shift once so TrackPath.timesMs is
  // replay-relative for GPU time filtering.
  for (const track of tracks.values()) {
    const times = track.path.timesMs;
    for (let index = 0; index < times.length; index += 1) times[index] -= startMs;
  }

  const trackFor = (flightId: string) => {
    const track = tracks.get(flightId);
    if (!track) throw new Error(`Unknown flight id: ${flightId}`);
    return track;
  };

  return {
    startMs,
    endMs,
    pilots: entries.map(({ summary, isGhost }) => ({
      flightId: summary.id,
      summary,
      isGhost,
    })),
    frameAt: (flightId, tMs) => frameAt(trackFor(flightId), tMs - startMs),
    distanceAt: (flightId, tMs) => distanceAt(trackFor(flightId), tMs - startMs),
    pathFor: (flightId) => trackFor(flightId).path,
    bounds: () => {
      const bounds: FlightBounds = [Infinity, Infinity, -Infinity, -Infinity];
      for (const { summary } of entries) {
        bounds[0] = Math.min(bounds[0], summary.bounds[0]);
        bounds[1] = Math.min(bounds[1], summary.bounds[1]);
        bounds[2] = Math.max(bounds[2], summary.bounds[2]);
        bounds[3] = Math.max(bounds[3], summary.bounds[3]);
      }
      return bounds;
    },
  };
}

/** Real-time distance and altitude delta between the hero pilot and a ghost track.
 *  Positive deltaKm means the hero has flown farther along track at timeMs;
 *  positive deltaAltM means the hero is higher than the ghost. */
export function computeGhostDelta(
  replay: Replay,
  heroFlightId: string,
  ghostFlightId: string,
  timeMs: number,
  label?: string,
): GhostDelta {
  const heroFrame = replay.frameAt(heroFlightId, timeMs);
  const ghostFrame = replay.frameAt(ghostFlightId, timeMs);
  const heroTrackKm = replay.distanceAt(heroFlightId, timeMs);
  const ghostTrackKm = replay.distanceAt(ghostFlightId, timeMs);
  const horizontalSeparationKm = haversineDistanceKm(
    { latitude: heroFrame.lngLat[1], longitude: heroFrame.lngLat[0] },
    { latitude: ghostFrame.lngLat[1], longitude: ghostFrame.lngLat[0] },
  );
  const pilotMeta = replay.pilots.find((p) => p.flightId === ghostFlightId);
  return {
    ghostId: ghostFlightId,
    label: label ?? pilotMeta?.summary.title ?? pilotMeta?.summary.pilotName ?? ghostFlightId,
    deltaKm: heroTrackKm - ghostTrackKm,
    deltaAltM: heroFrame.altitudeM - ghostFrame.altitudeM,
    horizontalSeparationKm,
    ghostAirborne: ghostFrame.airborne,
    heroTrackKm,
    ghostTrackKm,
    ghostAltitudeM: ghostFrame.altitudeM,
  };
}

export function computeGhostDeltas(
  replay: Replay,
  heroFlightId: string,
  ghosts: readonly Pick<GhostTrackMeta, "id" | "label">[],
  timeMs: number,
): GhostDelta[] {
  return ghosts.map((ghost) =>
    computeGhostDelta(replay, heroFlightId, ghost.id, timeMs, ghost.label),
  );
}

function buildTrack(summary: FlightSummary, file: FlightTrackFile): Track {
  const { seconds, longitudes, latitudes, altitudes, altitudesBaro } = file;
  const fixCount = seconds.length;

  const positions = new Float64Array(fixCount * 3);
  const timesMs = new Float64Array(fixCount);
  const cumulativeKm = new Float64Array(fixCount);
  for (let index = 0; index < fixCount; index += 1) {
    positions[index * 3] = longitudes[index];
    positions[index * 3 + 1] = latitudes[index];
    positions[index * 3 + 2] = altitudes[index];
    timesMs[index] = file.startMs + seconds[index] * 1000;
    if (index > 0) {
      cumulativeKm[index] =
        cumulativeKm[index - 1] +
        haversineDistanceKm(
          { longitude: longitudes[index - 1], latitude: latitudes[index - 1] },
          { longitude: longitudes[index], latitude: latitudes[index] },
        );
    }
  }

  const speedKmh = new Float64Array(fixCount);
  const varioMs = new Float64Array(fixCount);
  const headingDeg = new Float64Array(fixCount);
  const varioAltitudes = altitudesBaro ?? altitudes;

  if (fixCount >= 2) {
    forEachWindow(seconds, SPEED_HALF_WINDOW_S, (index, low, high) => {
      const dt = seconds[high] - seconds[low];
      speedKmh[index] = dt > 0 ? ((cumulativeKm[high] - cumulativeKm[low]) / dt) * 3600 : 0;
    });
    forEachWindow(seconds, VARIO_HALF_WINDOW_S, (index, low, high) => {
      const dt = seconds[high] - seconds[low];
      varioMs[index] = dt > 0 ? (varioAltitudes[high] - varioAltitudes[low]) / dt : 0;
    });
    forEachWindow(seconds, HEADING_HALF_WINDOW_S, (index, low, high) => {
      const raw =
        cumulativeKm[high] > cumulativeKm[low]
          ? bearingDegrees(
              { latitude: latitudes[low], longitude: longitudes[low] },
              { latitude: latitudes[high], longitude: longitudes[high] },
            )
          : normalizeDegrees(headingDeg[index - 1] ?? 0);
      headingDeg[index] =
        index === 0 ? raw : headingDeg[index - 1] + shortestArcDelta(headingDeg[index - 1], raw);
    });
  }

  const turnRateDegS = new Float64Array(fixCount);
  if (fixCount >= 2) {
    forEachWindow(seconds, TURN_HALF_WINDOW_S, (index, low, high) => {
      const dt = seconds[high] - seconds[low];
      turnRateDegS[index] = dt > 0 ? (headingDeg[high] - headingDeg[low]) / dt : 0;
    });
  }

  return {
    summary,
    path: { positions, timesMs, varioMs },
    cumulativeKm,
    totalKm: cumulativeKm[fixCount - 1] ?? 0,
    speedKmh,
    varioMs,
    headingDeg,
    turnRateDegS,
    cursor: 0,
  };
}

function distanceAt(track: Track, relMs: number): number {
  const times = track.path.timesMs;
  const lastIndex = times.length - 1;
  if (lastIndex <= 0 || relMs <= times[0]) return 0;
  if (relMs >= times[lastIndex]) return track.totalKm;
  const index = segmentIndex(track, relMs);
  const span = times[index + 1] - times[index];
  const ratio = span > 0 ? (relMs - times[index]) / span : 0;
  return lerp(track.cumulativeKm[index], track.cumulativeKm[index + 1], ratio);
}

function frameAt(track: Track, relMs: number): PilotFrame {
  const times = track.path.timesMs;
  const lastIndex = times.length - 1;
  if (lastIndex <= 0) return fixFrame(track, 0, relMs === times[0]);
  if (relMs <= times[0]) return fixFrame(track, 0, relMs === times[0]);
  if (relMs >= times[lastIndex]) return fixFrame(track, lastIndex, relMs === times[lastIndex]);

  const index = segmentIndex(track, relMs);
  const span = times[index + 1] - times[index];
  const ratio = span > 0 ? (relMs - times[index]) / span : 0;
  const { cumulativeKm, speedKmh, varioMs, headingDeg, turnRateDegS, totalKm } = track;
  const { positions } = track.path;
  const at = index * 3;
  const distanceKm = lerp(cumulativeKm[index], cumulativeKm[index + 1], ratio);
  return {
    lngLat: [
      lerp(positions[at], positions[at + 3], ratio),
      lerp(positions[at + 1], positions[at + 4], ratio),
    ],
    altitudeM: lerp(positions[at + 2], positions[at + 5], ratio),
    headingDeg: normalizeDegrees(lerp(headingDeg[index], headingDeg[index + 1], ratio)),
    speedKmh: lerp(speedKmh[index], speedKmh[index + 1], ratio),
    varioMs: lerp(varioMs[index], varioMs[index + 1], ratio),
    turnRateDegS: lerp(turnRateDegS[index], turnRateDegS[index + 1], ratio),
    airborne: true,
    // trackFraction maps by cumulative distance because line-progress is distance-parameterized.
    trackFraction: totalKm > 0 ? distanceKm / totalKm : 0,
  };
}

function fixFrame(track: Track, index: number, airborne: boolean): PilotFrame {
  const at = index * 3;
  const { positions } = track.path;
  return {
    lngLat: [positions[at], positions[at + 1]],
    altitudeM: positions[at + 2],
    headingDeg: normalizeDegrees(track.headingDeg[index]),
    speedKmh: track.speedKmh[index],
    varioMs: track.varioMs[index],
    turnRateDegS: track.turnRateDegS[index],
    airborne,
    trackFraction: track.totalKm > 0 ? track.cumulativeKm[index] / track.totalKm : 0,
  };
}

// Cached-cursor segment lookup: O(1) while playback advances within or into
// the next segment, O(log n) binary search on an arbitrary seek.
function segmentIndex(track: Track, relMs: number): number {
  const times = track.path.timesMs;
  const lastSegment = times.length - 2;
  let index = Math.min(track.cursor, lastSegment);
  if (!(times[index] <= relMs && relMs <= times[index + 1])) {
    if (index < lastSegment && times[index + 1] <= relMs && relMs <= times[index + 2]) {
      index += 1;
    } else {
      let low = 0;
      let high = lastSegment;
      while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (times[middle] <= relMs) low = middle;
        else high = middle - 1;
      }
      index = low;
    }
  }
  track.cursor = index;
  return index;
}
