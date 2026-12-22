import type { FlightAnalysis } from "./analysis.js";
import type { FlightSummary, FlightTrackFile, ReplaySyncMode } from "./types.js";

/**
 * Pure time-alignment helpers for multi-flight 3D replays.
 *
 * In `"clock"` sync, every track rides its real wall-clock timestamps (true
 * gaggle positions in the sky). In `"takeoff"` sync, every track shifts onto a
 * shared anchor timestamp (the primary flight's takeoff) so runs from different
 * days — or staggered launches on the same day — race side by side from T+00:00
 * while keeping realistic daytime solar lighting and zero dead-air gaps.
 */

export function hasMixedFlightDates(
  summaries: readonly Pick<FlightSummary, "flightDate">[],
): boolean {
  if (summaries.length <= 1) return false;
  const firstDate = summaries[0].flightDate;
  for (let index = 1; index < summaries.length; index += 1) {
    if (summaries[index].flightDate !== firstDate) return true;
  }
  return false;
}

export function defaultSyncModeForFlights(
  summaries: readonly Pick<FlightSummary, "flightDate">[],
): ReplaySyncMode {
  return hasMixedFlightDates(summaries) ? "takeoff" : "clock";
}

export function resolveSyncMode(
  summaries: readonly Pick<FlightSummary, "flightDate">[],
  preference: ReplaySyncMode | null | undefined,
): ReplaySyncMode {
  if (summaries.length <= 1) return "clock";
  if (hasMixedFlightDates(summaries)) return "takeoff";
  return preference ?? "clock";
}

export function trackFirstFixMs(file: Pick<FlightTrackFile, "startMs" | "seconds">): number {
  return file.startMs + (file.seconds[0] ?? 0) * 1000;
}

export function trackOffsetMs({
  anchorMs,
  firstFixMs,
  syncMode,
}: {
  anchorMs: number;
  firstFixMs: number;
  syncMode: ReplaySyncMode;
}): number {
  return syncMode === "takeoff" ? anchorMs - firstFixMs : 0;
}

export function alignTrackFile(file: FlightTrackFile, offsetMs: number): FlightTrackFile {
  if (offsetMs === 0) return file;
  return { ...file, startMs: file.startMs + offsetMs };
}

/** Shifts a cached wall-clock FlightAnalysis into aligned scene timestamps
 *  in O(climbs + glides), keeping underlying caches warm across sync toggles. */
export function shiftFlightAnalysis(analysis: FlightAnalysis, offsetMs: number): FlightAnalysis {
  if (offsetMs === 0) return analysis;
  return {
    circling: analysis.circling.map((span) => ({
      endMs: span.endMs + offsetMs,
      startMs: span.startMs + offsetMs,
    })),
    climbs: analysis.climbs.map((climb) => ({
      ...climb,
      circles: climb.circles.map((circle) => ({
        ...circle,
        timeMs: circle.timeMs + offsetMs,
      })),
      endMs: climb.endMs + offsetMs,
      startMs: climb.startMs + offsetMs,
      topMs: climb.topMs + offsetMs,
      wind: climb.wind ? { ...climb.wind, timeMs: climb.wind.timeMs + offsetMs } : null,
    })),
    glides: analysis.glides.map((glide) => ({
      ...glide,
      endMs: glide.endMs + offsetMs,
      startMs: glide.startMs + offsetMs,
    })),
    loggedWind: analysis.loggedWind
      ? { ...analysis.loggedWind, startMs: analysis.loggedWind.startMs + offsetMs }
      : null,
  };
}

export function toSceneMs(realMs: number, offsetMs: number): number {
  return realMs + offsetMs;
}

export function toRealMs(sceneMs: number, offsetMs: number): number {
  return sceneMs - offsetMs;
}
