import { degreesToRadians } from "@azohra/meteo.core";
import { KM_PER_DEGREE_LATITUDE } from "./geo.js";
import type { FlightTrackFile, LonLat } from "./types.js";

const DEFAULT_TOLERANCE_KM = 0.08;
const TOLERANCE_SEARCH_STEPS = 48;

export type SimplifyTrackLineOptions = {
  /** Largest distance a dropped fix may sit from the simplified line, in km (default 0.08). */
  toleranceKm?: number;
  /** Output length cap. The tolerance rises until the line fits; values below 2 act as 2
   *  because both endpoints are always kept. */
  maxPoints?: number;
};

// Distance to the segment, not its infinite line: circuits that close on themselves have a
// zero-length chord, and out-and-return legs overshoot theirs.
function segmentDistanceKm(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const along =
    lengthSquared === 0
      ? 0
      : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSquared));
  return Math.hypot(px - (ax + along * dx), py - (ay + along * dy));
}

/** For each fix, the tolerance below which Ramer-Douglas-Peucker keeps it. Fixes already
 *  dropped at `toleranceKm` stay 0; endpoints are Infinity. A split is only reached while its
 *  parent survives, so its value never exceeds the parent's. */
function keepTolerances(xKm: Float64Array, yKm: Float64Array, toleranceKm: number): Float64Array {
  const last = xKm.length - 1;
  const keepBelow = new Float64Array(xKm.length);
  keepBelow[0] = Infinity;
  keepBelow[last] = Infinity;
  const pending: [start: number, end: number, parentKm: number][] = [[0, last, Infinity]];
  for (let span = pending.pop(); span; span = pending.pop()) {
    const [start, end, parentKm] = span;
    let farthest = -1;
    let farthestKm = toleranceKm;
    for (let index = start + 1; index < end; index += 1) {
      const distanceKm = segmentDistanceKm(
        xKm[index],
        yKm[index],
        xKm[start],
        yKm[start],
        xKm[end],
        yKm[end],
      );
      if (distanceKm > farthestKm) {
        farthest = index;
        farthestKm = distanceKm;
      }
    }
    if (farthest < 0) continue;
    const keptKm = Math.min(farthestKm, parentKm);
    keepBelow[farthest] = keptKm;
    pending.push([start, farthest, keptKm], [farthest, end, keptKm]);
  }
  return keepBelow;
}

/** Simplifies a track to a [longitude, latitude] line for maps and previews, using
 *  Ramer-Douglas-Peucker in local equirectangular km. Every returned point is an original
 *  fix, and the first and last fixes are always kept. */
export function simplifyTrackLine(
  track: Pick<FlightTrackFile, "longitudes" | "latitudes">,
  options: SimplifyTrackLineOptions = {},
): LonLat[] {
  const { longitudes, latitudes } = track;
  const toleranceKm = options.toleranceKm ?? DEFAULT_TOLERANCE_KM;
  const maxPoints = Math.max(2, options.maxPoints ?? Infinity);
  const points = longitudes.map((longitude, index): LonLat => [longitude, latitudes[index]]);
  if (points.length <= 2) return points;

  let south = Infinity;
  let north = -Infinity;
  for (const latitude of latitudes) {
    south = Math.min(south, latitude);
    north = Math.max(north, latitude);
  }
  const kmPerDegreeLongitude =
    KM_PER_DEGREE_LATITUDE * Math.cos(degreesToRadians((south + north) / 2));
  const keepBelow = keepTolerances(
    Float64Array.from(
      longitudes,
      (longitude) => (longitude - longitudes[0]) * kmPerDegreeLongitude,
    ),
    Float64Array.from(latitudes, (latitude) => (latitude - latitudes[0]) * KM_PER_DEGREE_LATITUDE),
    toleranceKm,
  );
  const keptAt = (km: number) => points.filter((_, index) => keepBelow[index] > km);

  const line = keptAt(toleranceKm);
  if (line.length <= maxPoints) return line;

  // At the largest interior value only the endpoints survive, so `high` always fits the cap,
  // even when equal deviations make the length skip past it.
  let low = toleranceKm;
  let high = keepBelow.reduce((max, km) => (km < Infinity ? Math.max(max, km) : max), 0);
  for (let step = 0; step < TOLERANCE_SEARCH_STEPS; step += 1) {
    const middle = (low + high) / 2;
    if (keptAt(middle).length > maxPoints) low = middle;
    else high = middle;
  }
  return keptAt(high);
}
