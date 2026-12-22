import { degreesToRadians, msToKmh, normalizeDegrees, radiansToDegrees } from "@azohra/meteo.core";
import { haversineDistanceKm, METERS_PER_DEGREE_LATITUDE, shortestArcDelta } from "./geo.js";
import { roundTo } from "./math.js";
import type {
  FlightBounds,
  FlightHighlight,
  FlightSummary,
  FlightTrackFile,
  LoggedWind,
} from "./types.js";

// What a flight's own fixes say about it: where the pilot circled, what each
// climb gave, the wind those climbs drifted in, and how each glide went. Pure
// arithmetic over the stored track: no forecast, no model, nothing assumed
// beyond "a circling glider drifts with the air it climbs in". Where the
// pilot's instrument logged its own wind, that reading is the wind.

const TURN_RATE_DEG_S = 6;
const ENTER_CIRCLING_S = 15;
const EXIT_CIRCLING_S = 12;
const MIN_CIRCLING_S = 30;
const MIN_CIRCLING_TURN_DEG = 360;
const MERGE_GAP_S = 60;
const MOVING_KMH = 8;
const MIN_CLIMB_GAIN_M = 50;
const MIN_WIND_CIRCLES = 4;
const MIN_DRIFT_TO_SCATTER = 2;
const MIN_GLIDE_S = 30;
const MIN_GLIDE_LOSS_M = 10;
const HEADING_HALF_WINDOW_S = 3;
const TURN_HALF_WINDOW_S = 5;
const DEFAULT_VARIO_HALF_WINDOW_S = 5;
const DEFAULT_SPEED_HALF_WINDOW_S = 4;
const HIGHLIGHT_VARIO_WINDOW_S = 30;
const HIGHLIGHT_SPEED_WINDOW_S = 15;

export type TimeSpan = { startMs: number; endMs: number };

export type ThermalCircle = {
  altitudeM: number;
  lngLat: [number, number];
  timeMs: number;
};

export type MeasuredWind = {
  // Where the wind blows from, compass degrees.
  fromDeg: number;
  speedKmh: number;
  // The middle of the height band the drift was measured over.
  altitudeM: number;
  timeMs: number;
};

export type Climb = {
  startMs: number;
  // The climb's top: where it stopped gaining, not where circling stopped.
  topMs: number;
  endMs: number;
  startIndex: number;
  topIndex: number;
  endIndex: number;
  baseM: number;
  topM: number;
  gainM: number;
  averageMs: number;
  // Each full turn's centre: the thermal's core as the pilot flew it.
  circles: ThermalCircle[];
  wind: MeasuredWind | null;
};

export type Glide = {
  startMs: number;
  endMs: number;
  startIndex: number;
  endIndex: number;
  distanceKm: number;
  heightLostM: number;
  // Distance over the ground per metre lost; null when height held.
  ratio: number | null;
  speedKmh: number;
};

export type FlightAnalysis = {
  circling: TimeSpan[];
  climbs: Climb[];
  glides: Glide[];
  // The instrument's own wind, seconds from startMs; null when it logged none.
  loggedWind: (LoggedWind & { startMs: number }) | null;
};

export type GlideStats = {
  thermalCount: number;
  totalClimbM: number;
  bestClimbMs: number;
  meanClimbMs: number;
  glideCount: number;
  totalGlideKm: number;
  meanGlideRatio: number | null;
  bestGlideRatio: number | null;
  meanGlideSpeedKmh: number | null;
  circlingFraction: number;
};

type Local = { x: Float64Array; y: Float64Array; toLngLat(x: number, y: number): [number, number] };

// Flat metres east and north of the first fix: across a flight's span local
// diffs stay well below GPS noise.
function localFrame(file: FlightTrackFile): Local {
  const longitude0 = file.longitudes[0];
  const latitude0 = file.latitudes[0];
  const east = METERS_PER_DEGREE_LATITUDE * Math.cos(degreesToRadians(latitude0));
  const x = Float64Array.from(file.longitudes, (longitude) => (longitude - longitude0) * east);
  const y = Float64Array.from(
    file.latitudes,
    (latitude) => (latitude - latitude0) * METERS_PER_DEGREE_LATITUDE,
  );
  return {
    toLngLat: (px, py) => [longitude0 + px / east, latitude0 + py / METERS_PER_DEGREE_LATITUDE],
    x,
    y,
  };
}

// visit(index, low, high) over the fixes spanning a centred time window.
export function forEachWindow(
  seconds: ArrayLike<number>,
  halfWindowS: number,
  visit: (index: number, low: number, high: number) => void,
): void {
  let low = 0;
  let high = 0;
  for (let index = 0; index < seconds.length; index += 1) {
    while (seconds[low] < seconds[index] - halfWindowS) low += 1;
    while (high + 1 < seconds.length && seconds[high + 1] <= seconds[index] + halfWindowS) {
      high += 1;
    }
    visit(
      index,
      low === high ? Math.max(0, index - 1) : low,
      low === high ? Math.min(seconds.length - 1, index + 1) : high,
    );
  }
}

export function analyzeFlight(file: FlightTrackFile): FlightAnalysis {
  const { seconds, altitudes } = file;
  const count = seconds.length;
  const loggedWind = file.wind ? { ...file.wind, startMs: file.startMs } : null;
  if (count < 3) return { circling: [], climbs: [], glides: [], loggedWind };
  const vario = file.altitudesBaro ?? altitudes;
  const timeMs = (index: number) => file.startMs + seconds[index] * 1000;
  const local = localFrame(file);

  const along = new Float64Array(count);
  for (let index = 1; index < count; index += 1) {
    along[index] =
      along[index - 1] +
      Math.hypot(local.x[index] - local.x[index - 1], local.y[index] - local.y[index - 1]);
  }

  // Unwrapped course over ground, then its rate of change.
  const heading = new Float64Array(count);
  const speedKmh = new Float64Array(count);
  forEachWindow(seconds, HEADING_HALF_WINDOW_S, (index, low, high) => {
    const dt = seconds[high] - seconds[low];
    const dx = local.x[high] - local.x[low];
    const dy = local.y[high] - local.y[low];
    const raw =
      dx === 0 && dy === 0 ? (heading[index - 1] ?? 0) : radiansToDegrees(Math.atan2(dx, dy));
    heading[index] =
      index === 0 ? raw : heading[index - 1] + shortestArcDelta(heading[index - 1], raw);
    speedKmh[index] = dt > 0 ? msToKmh((along[high] - along[low]) / dt) : 0;
  });
  const turning = new Uint8Array(count);
  forEachWindow(seconds, TURN_HALF_WINDOW_S, (index, low, high) => {
    const dt = seconds[high] - seconds[low];
    const rate = dt > 0 ? (heading[high] - heading[low]) / dt : 0;
    turning[index] = Math.abs(rate) >= TURN_RATE_DEG_S && speedKmh[index] >= MOVING_KMH ? 1 : 0;
  });

  // Hysteresis: circling starts once turning has held ENTER_CIRCLING_S and
  // ends once straight flight has held EXIT_CIRCLING_S.
  const spells: [number, number][] = [];
  let spellStart = -1;
  let runStart = 0;
  for (let index = 1; index <= count; index += 1) {
    const ended = index === count || turning[index] !== turning[runStart];
    if (!ended) continue;
    const runSeconds = seconds[index - 1] - seconds[runStart];
    if (turning[runStart] && spellStart < 0 && runSeconds >= ENTER_CIRCLING_S) {
      spellStart = runStart;
    }
    if (
      !turning[runStart] &&
      spellStart >= 0 &&
      (runSeconds >= EXIT_CIRCLING_S || index === count)
    ) {
      spells.push([spellStart, runStart]);
      spellStart = -1;
    }
    if (index === count && spellStart >= 0) spells.push([spellStart, count - 1]);
    runStart = index;
  }

  const merged: [number, number][] = [];
  for (const spell of spells) {
    const previous = merged.at(-1);
    if (previous && seconds[spell[0]] - seconds[previous[1]] < MERGE_GAP_S) previous[1] = spell[1];
    else merged.push([...spell]);
  }
  const circlingSpells = merged.filter(
    ([start, end]) =>
      seconds[end] - seconds[start] >= MIN_CIRCLING_S &&
      Math.abs(heading[end] - heading[start]) >= MIN_CIRCLING_TURN_DEG,
  );

  const climbs: Climb[] = [];
  for (const [start, end] of circlingSpells) {
    let topIndex = start;
    for (let index = start; index <= end; index += 1) {
      if (altitudes[index] > altitudes[topIndex]) topIndex = index;
    }
    const gainM = altitudes[topIndex] - altitudes[start];
    if (gainM < MIN_CLIMB_GAIN_M || topIndex === start) continue;
    const dt = seconds[topIndex] - seconds[start];
    if (dt <= 0) continue;
    const circles = circleCentres(file, local, heading, start, end);
    climbs.push({
      averageMs: (vario[topIndex] - vario[start]) / dt,
      baseM: altitudes[start],
      circles,
      endIndex: end,
      endMs: timeMs(end),
      gainM,
      startIndex: start,
      startMs: timeMs(start),
      topIndex,
      topM: altitudes[topIndex],
      topMs: timeMs(topIndex),
      wind: driftWind(circles),
    });
  }

  // Glides are the straight flight between circling: from launch, or where
  // circling ended, to the next circling, or landing.
  const glides: Glide[] = [];
  const bounds = [0, ...circlingSpells.flat(), count - 1];
  for (let at = 0; at < bounds.length; at += 2) {
    const start = bounds[at];
    const end = bounds[at + 1];
    const durationS = seconds[end] - seconds[start];
    if (durationS < MIN_GLIDE_S) continue;
    const distanceM = along[end] - along[start];
    const heightLostM = vario[start] - vario[end];
    glides.push({
      distanceKm: distanceM / 1000,
      endIndex: end,
      endMs: timeMs(end),
      heightLostM,
      ratio: heightLostM >= MIN_GLIDE_LOSS_M ? distanceM / heightLostM : null,
      speedKmh: (distanceM / durationS) * 3.6,
      startIndex: start,
      startMs: timeMs(start),
    });
  }

  return {
    circling: circlingSpells.map(([start, end]) => ({
      endMs: timeMs(end),
      startMs: timeMs(start),
    })),
    climbs,
    glides,
    loggedWind,
  };
}

// The mean position of each full 360° the pilot turned: over a whole circle
// the orbit cancels, leaving the thermal core.
function circleCentres(
  file: FlightTrackFile,
  local: Local,
  heading: Float64Array,
  start: number,
  end: number,
): ThermalCircle[] {
  const circles: ThermalCircle[] = [];
  let from = start;
  for (let index = start + 1; index <= end; index += 1) {
    if (Math.abs(heading[index] - heading[from]) < 360) continue;
    let x = 0;
    let y = 0;
    let altitude = 0;
    const fixes = index - from;
    for (let at = from; at < index; at += 1) {
      x += local.x[at];
      y += local.y[at];
      altitude += file.altitudes[at];
    }
    circles.push({
      altitudeM: altitude / fixes,
      lngLat: local.toLngLat(x / fixes, y / fixes),
      timeMs: file.startMs + ((file.seconds[from] + file.seconds[index]) / 2) * 1000,
    });
    from = index;
  }
  return circles;
}

// A least-squares fit of the circle centres against time: the thermal's
// drift, which is the wind it rose through.
export function driftWind(circles: ThermalCircle[]): MeasuredWind | null {
  if (circles.length < MIN_WIND_CIRCLES) return null;
  const latitude0 = circles[0].lngLat[1];
  const east = METERS_PER_DEGREE_LATITUDE * Math.cos((latitude0 * Math.PI) / 180);
  const points = circles.map(({ lngLat, timeMs }) => ({
    t: (timeMs - circles[0].timeMs) / 1000,
    x: (lngLat[0] - circles[0].lngLat[0]) * east,
    y: (lngLat[1] - circles[0].lngLat[1]) * METERS_PER_DEGREE_LATITUDE,
  }));
  const meanT = points.reduce((sum, point) => sum + point.t, 0) / points.length;
  const meanX = points.reduce((sum, point) => sum + point.x, 0) / points.length;
  const meanY = points.reduce((sum, point) => sum + point.y, 0) / points.length;
  let spread = 0;
  let vx = 0;
  let vy = 0;
  for (const point of points) {
    spread += (point.t - meanT) ** 2;
    vx += (point.t - meanT) * (point.x - meanX);
    vy += (point.t - meanT) * (point.y - meanY);
  }
  if (spread === 0) return null;
  vx /= spread;
  vy /= spread;
  let residual = 0;
  for (const point of points) {
    const dt = point.t - meanT;
    residual += (point.x - meanX - vx * dt) ** 2 + (point.y - meanY - vy * dt) ** 2;
  }
  const scatterM = Math.sqrt(residual / points.length);
  const driftM = Math.hypot(vx, vy) * (points.at(-1)!.t - points[0].t);
  if (driftM < MIN_DRIFT_TO_SCATTER * scatterM) return null;
  const altitudes = circles.map((circle) => circle.altitudeM);
  return {
    altitudeM: (Math.min(...altitudes) + Math.max(...altitudes)) / 2,
    // The drift points downwind; the wind comes from the opposite bearing.
    fromDeg: normalizeDegrees(radiansToDegrees(Math.atan2(-vx, -vy))),
    speedKmh: msToKmh(Math.hypot(vx, vy)),
    timeMs: circles.at(-1)!.timeMs,
  };
}

/** Whether the pilot is circling at a moment, climbing or not. */
export function circlingAt(analysis: FlightAnalysis, tMs: number): boolean {
  return analysis.circling.some((span) => tMs >= span.startMs && tMs <= span.endMs);
}

const WIND_WINDOW_MS = 30 * 60_000;
const STEADY_WIND = 0.7;
const LOGGED_WIND_STALE_MS = 5 * 60_000;

export type WindReading = {
  fromDeg: number;
  speedKmh: number;
  timeMs: number;
  steady: boolean;
  source: "instrument" | "drift";
};

/** The wind at a moment: the instrument's latest logged reading where it
 *  logged one recently, otherwise what the thermals' drift had measured by
 *  then, or null before the first climb that measured it. */
export function windBy(analysis: FlightAnalysis, tMs: number): WindReading | null {
  return loggedWindAt(analysis, tMs) ?? driftWindBy(analysis, tMs);
}

function loggedWindAt(analysis: FlightAnalysis, tMs: number): WindReading | null {
  const logged = analysis.loggedWind;
  if (!logged) return null;
  const second = (tMs - logged.startMs) / 1000;
  let low = 0;
  let high = logged.seconds.length - 1;
  if (high < 0 || logged.seconds[0] > second) return null;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (logged.seconds[middle] <= second) low = middle;
    else high = middle - 1;
  }
  const timeMs = logged.startMs + logged.seconds[low] * 1000;
  if (tMs - timeMs > LOGGED_WIND_STALE_MS) return null;
  return {
    fromDeg: logged.fromDeg[low],
    source: "instrument",
    speedKmh: logged.speedKmh[low],
    steady: true,
    timeMs,
  };
}

function driftWindBy(analysis: FlightAnalysis, tMs: number): WindReading | null {
  const measured = analysis.climbs.flatMap((climb) =>
    climb.wind && climb.wind.timeMs <= tMs
      ? [{ weight: climb.circles.length, wind: climb.wind }]
      : [],
  );
  const latest = measured.at(-1);
  if (!latest) return null;
  const recent = measured.filter(({ wind }) => wind.timeMs >= latest.wind.timeMs - WIND_WINDOW_MS);
  let east = 0;
  let north = 0;
  let total = 0;
  let speeds = 0;
  for (const { weight, wind } of recent) {
    const radians = degreesToRadians(wind.fromDeg + 180);
    east += weight * wind.speedKmh * Math.sin(radians);
    north += weight * wind.speedKmh * Math.cos(radians);
    speeds += weight * wind.speedKmh;
    total += weight;
  }
  const speedKmh = Math.hypot(east, north) / total;
  return {
    fromDeg: normalizeDegrees(radiansToDegrees(Math.atan2(-east, -north))),
    source: "drift",
    speedKmh,
    steady: speeds > 0 && (speedKmh * total) / speeds >= STEADY_WIND,
    timeMs: latest.wind.timeMs,
  };
}

/** Cumulative haversine track distance in kilometres (index-aligned with fixes). */
export function cumulativeTrackDistanceKm(file: FlightTrackFile): Float64Array {
  const count = file.seconds.length;
  const cumulative = new Float64Array(count);
  for (let index = 1; index < count; index += 1) {
    cumulative[index] =
      cumulative[index - 1] +
      haversineDistanceKm(
        { latitude: file.latitudes[index - 1], longitude: file.longitudes[index - 1] },
        { latitude: file.latitudes[index], longitude: file.longitudes[index] },
      );
  }
  return cumulative;
}

/** Total track distance flown over the ground, in kilometres. */
export function computeTrackDistanceKm(file: FlightTrackFile): number {
  const cumulative = cumulativeTrackDistanceKm(file);
  return cumulative.length > 0 ? cumulative[cumulative.length - 1] : 0;
}

/** Centred-window smoothed climb/sink rate (m/s), preferring barometric altitude when present. */
export function computeSmoothedVario(
  file: FlightTrackFile,
  halfWindowS = DEFAULT_VARIO_HALF_WINDOW_S,
): Float64Array {
  const count = file.seconds.length;
  const vario = new Float64Array(count);
  if (count < 2) return vario;
  const source = file.altitudesBaro ?? file.altitudes;
  forEachWindow(file.seconds, halfWindowS, (index, low, high) => {
    const dt = file.seconds[high] - file.seconds[low];
    vario[index] = dt > 0 ? (source[high] - source[low]) / dt : 0;
  });
  return vario;
}

/** Centred-window smoothed ground speed (km/h). */
export function computeSmoothedSpeedKmh(
  file: FlightTrackFile,
  halfWindowS = DEFAULT_SPEED_HALF_WINDOW_S,
): Float64Array {
  const count = file.seconds.length;
  const speed = new Float64Array(count);
  if (count < 2) return speed;
  const cumulative = cumulativeTrackDistanceKm(file);
  forEachWindow(file.seconds, halfWindowS, (index, low, high) => {
    const dt = file.seconds[high] - file.seconds[low];
    speed[index] = dt > 0 ? ((cumulative[high] - cumulative[low]) / dt) * 3600 : 0;
  });
  return speed;
}

/** Height above ground level (metres) for each fix; NaN where ground elevation is unavailable. */
export function computeAglSeries(
  altitudes: ArrayLike<number>,
  groundM: ArrayLike<number> | null,
): Float32Array {
  const agl = new Float32Array(altitudes.length).fill(Number.NaN);
  if (!groundM) return agl;
  const count = Math.min(altitudes.length, groundM.length);
  for (let index = 0; index < count; index += 1) {
    const g = groundM[index];
    if (Number.isFinite(g) && Number.isFinite(altitudes[index])) {
      agl[index] = altitudes[index] - g;
    }
  }
  return agl;
}

function extremeWindowRate(
  seconds: readonly number[],
  startMs: number,
  altitudes: readonly number[],
  windowS: number,
  better: (candidate: number, current: number) => number,
): { value: number; timeMs: number } {
  let best = 0;
  let timeMs = startMs + (seconds[0] ?? 0) * 1000;
  let start = 0;
  for (let index = 1; index < seconds.length; index += 1) {
    while (seconds[index] - seconds[start] > windowS) start += 1;
    const from = start > 0 ? start - 1 : start;
    const spanS = seconds[index] - seconds[from];
    if (spanS < windowS / 2 || spanS <= 0) continue;
    const rate = (altitudes[index] - altitudes[from]) / spanS;
    if (better(rate, best) !== best) {
      best = rate;
      timeMs = startMs + (seconds[from] + spanS / 2) * 1000;
    }
  }
  return { value: roundTo(best, 1), timeMs: Math.round(timeMs) };
}

function extremeWindowSpeed(
  file: FlightTrackFile,
  windowS: number,
): { value: number; timeMs: number } {
  let best = 0;
  let timeMs = file.startMs + (file.seconds[0] ?? 0) * 1000;
  let start = 0;
  for (let index = 1; index < file.seconds.length; index += 1) {
    while (file.seconds[index] - file.seconds[start] > windowS) start += 1;
    const from = start > 0 ? start - 1 : start;
    const spanS = file.seconds[index] - file.seconds[from];
    if (spanS < windowS / 2 || spanS <= 0) continue;
    const distKm = haversineDistanceKm(
      { latitude: file.latitudes[from], longitude: file.longitudes[from] },
      { latitude: file.latitudes[index], longitude: file.longitudes[index] },
    );
    const speed = distKm / (spanS / 3600);
    if (speed > best) {
      best = speed;
      timeMs = file.startMs + (file.seconds[from] + spanS / 2) * 1000;
    }
  }
  return { value: roundTo(best, 1), timeMs: Math.round(timeMs) };
}

/** Extracts takeoff, landing, max-altitude, best 30s climb, and max 15s speed highlights. */
export function extractFlightHighlights(file: FlightTrackFile): {
  highlights: FlightHighlight[];
  maxAltitudeM: number;
  maxClimbMs: number;
  maxSinkMs: number;
  maxSpeedKmh: number;
} {
  if (file.seconds.length === 0) {
    return { highlights: [], maxAltitudeM: 0, maxClimbMs: 0, maxSinkMs: 0, maxSpeedKmh: 0 };
  }
  const startMs = file.startMs + file.seconds[0] * 1000;
  const endMs = file.startMs + file.seconds[file.seconds.length - 1] * 1000;
  let maxAltIndex = 0;
  for (let index = 1; index < file.altitudes.length; index += 1) {
    if (file.altitudes[index] > file.altitudes[maxAltIndex]) maxAltIndex = index;
  }
  const varioSource = file.altitudesBaro ?? file.altitudes;
  const climb = extremeWindowRate(
    file.seconds,
    file.startMs,
    varioSource,
    HIGHLIGHT_VARIO_WINDOW_S,
    Math.max,
  );
  const sink = extremeWindowRate(
    file.seconds,
    file.startMs,
    varioSource,
    HIGHLIGHT_VARIO_WINDOW_S,
    Math.min,
  );
  const speed = extremeWindowSpeed(file, HIGHLIGHT_SPEED_WINDOW_S);
  const maxAltitudeM = Math.round(file.altitudes[maxAltIndex]);

  const highlights: FlightHighlight[] = [
    { kind: "takeoff", timeMs: startMs, value: 0 },
    { kind: "landing", timeMs: endMs, value: 0 },
    {
      kind: "max-altitude",
      timeMs: file.startMs + file.seconds[maxAltIndex] * 1000,
      value: maxAltitudeM,
    },
    { kind: "max-speed", timeMs: speed.timeMs, value: speed.value },
  ];
  if (climb.value > 0) {
    highlights.push({ kind: "best-climb", timeMs: climb.timeMs, value: climb.value });
  }
  return {
    highlights,
    maxAltitudeM,
    maxClimbMs: climb.value,
    maxSinkMs: sink.value,
    maxSpeedKmh: speed.value,
  };
}

/** Aggregate thermal and glide efficiency statistics from a FlightAnalysis. */
export function computeGlideStats(analysis: FlightAnalysis, file?: FlightTrackFile): GlideStats {
  const totalClimbM = analysis.climbs.reduce((sum, climb) => sum + climb.gainM, 0);
  const bestClimbMs = analysis.climbs.reduce((best, climb) => Math.max(best, climb.averageMs), 0);
  const meanClimbMs =
    analysis.climbs.length > 0
      ? analysis.climbs.reduce((sum, climb) => sum + climb.averageMs, 0) / analysis.climbs.length
      : 0;

  const totalGlideKm = analysis.glides.reduce((sum, glide) => sum + glide.distanceKm, 0);
  const ratioGlides = analysis.glides.filter(
    (glide): glide is Glide & { ratio: number } => glide.ratio !== null && glide.heightLostM > 0,
  );
  const totalRatioLossM = ratioGlides.reduce((sum, glide) => sum + glide.heightLostM, 0);
  const totalRatioDistM = ratioGlides.reduce((sum, glide) => sum + glide.distanceKm * 1000, 0);
  const meanGlideRatio = totalRatioLossM > 0 ? roundTo(totalRatioDistM / totalRatioLossM, 1) : null;
  const bestGlideRatio =
    ratioGlides.length > 0
      ? roundTo(
          ratioGlides.reduce((best, glide) => Math.max(best, glide.ratio), 0),
          1,
        )
      : null;

  const totalGlideMs = analysis.glides.reduce(
    (sum, glide) => sum + (glide.endMs - glide.startMs),
    0,
  );
  const meanGlideSpeedKmh =
    totalGlideMs > 0 ? roundTo(totalGlideKm / (totalGlideMs / 3_600_000), 1) : null;

  let circlingFraction = 0;
  if (file && file.seconds.length >= 2) {
    const totalMs = (file.seconds[file.seconds.length - 1] - file.seconds[0]) * 1000;
    const circlingMs = analysis.circling.reduce(
      (sum, span) => sum + (span.endMs - span.startMs),
      0,
    );
    circlingFraction = totalMs > 0 ? roundTo(Math.min(1, circlingMs / totalMs), 3) : 0;
  }

  return {
    thermalCount: analysis.climbs.length,
    totalClimbM: Math.round(totalClimbM),
    bestClimbMs: roundTo(bestClimbMs, 2),
    meanClimbMs: roundTo(meanClimbMs, 2),
    glideCount: analysis.glides.length,
    totalGlideKm: roundTo(totalGlideKm, 2),
    meanGlideRatio,
    bestGlideRatio,
    meanGlideSpeedKmh,
    circlingFraction,
  };
}

/** Builds a complete FlightSummary from a FlightTrackFile and optional metadata. */
export function summarizeFlightTrack(
  file: FlightTrackFile,
  meta: {
    pilotName?: string;
    wing?: string | null;
    title?: string | null;
    flightDate?: string;
    siteName?: string | null;
    regionName?: string | null;
  } = {},
): FlightSummary {
  const firstSec = file.seconds[0] ?? 0;
  const lastSec = file.seconds[file.seconds.length - 1] ?? 0;
  const startMs = file.startMs + firstSec * 1000;
  const endMs = file.startMs + lastSec * 1000;
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (let index = 0; index < file.longitudes.length; index += 1) {
    const lng = file.longitudes[index];
    const lat = file.latitudes[index];
    if (lng < west) west = lng;
    if (lng > east) east = lng;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  }
  const bounds: FlightBounds =
    file.longitudes.length > 0 ? [west, south, east, north] : [0, 0, 0, 0];
  const { highlights, maxAltitudeM, maxClimbMs, maxSinkMs, maxSpeedKmh } =
    extractFlightHighlights(file);

  return {
    id: file.id,
    pilotName: meta.pilotName ?? "Pilot",
    wing: meta.wing ?? null,
    title: meta.title ?? null,
    siteName: meta.siteName ?? null,
    regionName: meta.regionName ?? null,
    flightDate: meta.flightDate ?? new Date(startMs).toISOString().slice(0, 10),
    startMs,
    endMs,
    durationSeconds: Math.max(0, Math.round(lastSec - firstSec)),
    trackKm: roundTo(computeTrackDistanceKm(file), 2),
    maxAltitudeM,
    maxClimbMs,
    maxSinkMs,
    maxSpeedKmh,
    bounds,
    highlights,
  };
}
