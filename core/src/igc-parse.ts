import IGCParser from "igc-parser";
import { summarizeFlightTrack } from "./analysis.js";
import { haversineDistanceKm } from "./geo.js";
import { roundTo } from "./math.js";
import {
  FLIGHT_TRACK_VERSION,
  type FlightSummary,
  type FlightTrackFile,
  type LoggedWind,
} from "./types.js";

const DAY_MS = 86_400_000;
const MAX_WIND_KMH = 150;
const GROUND_SPEED_KMH = 5;
const SPEED_WINDOW_MS = 15_000;
const SUSTAINED_FLIGHT_MS = 30_000;
const DEFAULT_MAX_POINTS = 20_000;
const MIN_VALID_BARO_M = -500;
const MAX_VALID_BARO_M = 20_000;

export class IgcParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IgcParseError";
  }
}

export type IgcFix = {
  timestampMs: number;
  latitude: number;
  longitude: number;
  altitude: number;
  pressureAltitude: number | null;
};

export type IgcWind = {
  timestampMs: number;
  fromDeg: number;
  speedKmh: number;
};

export type ExtractedIgcTrack = {
  fixes: IgcFix[];
  hasPressureAltitude: boolean;
  wind: IgcWind[];
  midnightRolloverCount: number;
};

export type IgcMetadata = {
  pilot: string | null;
  glider: string | null;
  gliderId: string | null;
  date: string | null;
  logger: string | null;
  site: string | null;
  hasGRecord: boolean;
  gRecordLineCount: number;
  fixCount: number;
  trackFixCount: number;
  hasBaroAltitude: boolean;
  midnightRolloverCount: number;
};

export type ParseIgcOptions = {
  /** When true, trims pre-launch and post-landing stationary ground time. Defaults to false
   *  so launch ground elevation and exact landing time remain intact for compliance audits. */
  trimGround?: boolean;
  /** Maximum number of fixes retained in the columnar track (default 20,000). */
  maxPoints?: number;
};

export type ParsedIgcFlight = {
  track: FlightTrackFile;
  metadata: IgcMetadata;
  summary: FlightSummary;
};

function fallbackHeader(lines: readonly string[], pattern: RegExp): string | null {
  for (const line of lines) {
    if (!line.startsWith("H")) continue;
    const match = pattern.exec(line);
    if (match?.[1]) {
      const value = match[1].trim();
      if (value.length > 0) return value;
    }
  }
  return null;
}

function countGRecordLines(lines: readonly string[]): number {
  let count = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length > 1 && trimmed.startsWith("G")) {
      count += 1;
    }
  }
  return count;
}

function formatLogger(flight: IGCParser.IGCFile): string | null {
  const parts = [flight.loggerManufacturer, flight.loggerType, flight.loggerId]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part && part !== "Unknown"));
  if (parts.length === 0) return null;
  return [...new Set(parts)].join(" ");
}

function isUsableBaroChannel(fixes: readonly IgcFix[]): boolean {
  if (fixes.length === 0) return false;
  const baros: number[] = [];
  let minGps = Infinity;
  let maxGps = -Infinity;
  let zeroCount = 0;
  for (const fix of fixes) {
    if (fix.altitude < minGps) minGps = fix.altitude;
    if (fix.altitude > maxGps) maxGps = fix.altitude;
    const baro = fix.pressureAltitude;
    if (
      baro === null ||
      !Number.isFinite(baro) ||
      baro < MIN_VALID_BARO_M ||
      baro > MAX_VALID_BARO_M
    ) {
      continue;
    }
    baros.push(baro);
    if (baro === 0) zeroCount += 1;
  }
  if (baros.length <= fixes.length / 2) return false;

  let minBaro = Infinity;
  let maxBaro = -Infinity;
  for (const b of baros) {
    if (b < minBaro) minBaro = b;
    if (b > maxBaro) maxBaro = b;
  }
  const gpsSpan = maxGps - minGps;
  const baroSpan = maxBaro - minBaro;

  // Many GPS-only loggers write `00000` into every pressure field.
  if (minBaro === 0 && maxBaro === 0) return false;
  if (zeroCount / baros.length >= 0.9 && (maxGps > 50 || gpsSpan > 20)) return false;
  // Stuck/constant baro sensor while GPS actually climbs/descends.
  if (baroSpan === 0 && gpsSpan >= 20) return false;
  return true;
}

// Per-fix baro with dropouts (null, out-of-range, or isolated zero spikes) bridged
// linearly in time between neighbouring valid samples.
function filledPressureAltitudes(fixes: readonly IgcFix[]): number[] | null {
  if (!isUsableBaroChannel(fixes)) return null;

  const nonZeroBaros = fixes
    .map((fix) => fix.pressureAltitude)
    .filter(
      (b): b is number =>
        b !== null &&
        Number.isFinite(b) &&
        b !== 0 &&
        b >= MIN_VALID_BARO_M &&
        b <= MAX_VALID_BARO_M,
    );
  const sortedNonZero = [...nonZeroBaros].sort((a, b) => a - b);
  const medianNonZero =
    sortedNonZero.length > 0 ? sortedNonZero[Math.floor(sortedNonZero.length / 2)] : 0;

  const out = fixes.map((fix) => {
    const b = fix.pressureAltitude;
    if (b === null || !Number.isFinite(b) || b < MIN_VALID_BARO_M || b > MAX_VALID_BARO_M) {
      return Number.NaN;
    }
    // Treat isolated 0 m baro spikes as sensor dropouts when the flight sits well above sea level.
    if (b === 0 && medianNonZero > 100 && fix.altitude > 100) {
      return Number.NaN;
    }
    return b;
  });

  if (out.every(Number.isNaN)) return null;

  let index = 0;
  let before = -1;
  while (index < out.length) {
    if (!Number.isNaN(out[index])) {
      before = index;
      index += 1;
      continue;
    }
    let after = index;
    while (after < out.length && Number.isNaN(out[after])) after += 1;
    for (let gap = index; gap < after; gap += 1) {
      if (before === -1) {
        out[gap] = out[after];
      } else if (after >= out.length) {
        out[gap] = out[before];
      } else {
        const spanMs = fixes[after].timestampMs - fixes[before].timestampMs;
        const fraction =
          spanMs === 0 ? 0 : (fixes[gap].timestampMs - fixes[before].timestampMs) / spanMs;
        out[gap] = out[before] + (out[after] - out[before]) * fraction;
      }
    }
    index = after;
  }
  return out;
}

function extractLoggedWind(
  records: readonly { timestamp: number; extensions: Record<string, string> }[],
): IgcWind[] {
  const wind: IgcWind[] = [];
  for (const { timestamp, extensions } of records) {
    if (extensions.WDI === undefined || extensions.WSP === undefined) continue;
    const fromDeg = Number(extensions.WDI);
    const speedKmh = Number(extensions.WSP);
    if (!Number.isFinite(fromDeg) || fromDeg < 0 || fromDeg > 360) continue;
    if (!Number.isFinite(speedKmh) || speedKmh < 0 || speedKmh > MAX_WIND_KMH) continue;
    wind.push({ fromDeg: fromDeg % 360, speedKmh, timestampMs: timestamp });
  }
  wind.sort((first, second) => first.timestampMs - second.timestampMs);
  return wind;
}

function flownWind(wind: readonly IgcWind[], startMs: number, endMs: number): LoggedWind | null {
  const logged: LoggedWind = { fromDeg: [], seconds: [], speedKmh: [] };
  for (const reading of wind) {
    if (reading.timestampMs < startMs || reading.timestampMs > endMs) continue;
    const second = Math.round((reading.timestampMs - startMs) / 1000);
    if (second <= (logged.seconds.at(-1) ?? -1)) continue;
    logged.seconds.push(second);
    logged.fromDeg.push(Math.round(reading.fromDeg));
    logged.speedKmh.push(roundTo(reading.speedKmh, 1));
  }
  return logged.seconds.length > 0 ? logged : null;
}

/** Thins dense tracks by uniform stride while always keeping the final fix. */
export function decimateFixes<T>(fixes: readonly T[], maxPoints = DEFAULT_MAX_POINTS): T[] {
  if (fixes.length <= maxPoints) return [...fixes];
  const stride = Math.ceil(fixes.length / maxPoints);
  const sampled = fixes.filter((_, index) => index % stride === 0);
  const last = fixes[fixes.length - 1];
  if (sampled[sampled.length - 1] !== last) sampled.push(last);
  return sampled;
}

function trailingSpeedKmh(fixes: readonly IgcFix[], index: number): number {
  if (index === 0) return 0;
  let start = index;
  while (start > 0 && fixes[index].timestampMs - fixes[start - 1].timestampMs <= SPEED_WINDOW_MS) {
    start -= 1;
  }
  if (start === index) start = index - 1;
  const hours = (fixes[index].timestampMs - fixes[start].timestampMs) / 3_600_000;
  return hours > 0 ? haversineDistanceKm(fixes[start], fixes[index]) / hours : 0;
}

/** Trims pre-launch and post-landing stationary ground fixes where speed stays below
 *  5 km/h; returns null when the track never sustains flight speed. */
export function trimGroundFixes(fixes: readonly IgcFix[]): IgcFix[] | null {
  if (fixes.length < 2) return null;
  let takeoffIndex = -1;
  let landingIndex = -1;
  let runStart = -1;
  for (let index = 0; index <= fixes.length; index += 1) {
    if (index < fixes.length && trailingSpeedKmh(fixes, index) >= GROUND_SPEED_KMH) {
      if (runStart < 0) runStart = index;
      continue;
    }
    if (runStart >= 0) {
      if (fixes[index - 1].timestampMs - fixes[runStart].timestampMs >= SUSTAINED_FLIGHT_MS) {
        if (takeoffIndex < 0) takeoffIndex = runStart;
        landingIndex = index - 1;
      }
      runStart = -1;
    }
  }
  if (takeoffIndex < 0) return null;
  const takeoffMs = fixes[takeoffIndex].timestampMs - SPEED_WINDOW_MS;
  while (takeoffIndex > 0 && fixes[takeoffIndex - 1].timestampMs > takeoffMs) {
    takeoffIndex -= 1;
  }
  return fixes.slice(takeoffIndex, landingIndex + 1);
}

function extractFixesFromParsedFlight(flight: IGCParser.IGCFile): ExtractedIgcTrack {
  const requireValid = flight.fixes.some((fix) => fix.valid);
  const fixes: IgcFix[] = [];
  let pressureCount = 0;
  let previousTimestampMs = Number.NEGATIVE_INFINITY;
  let previousTimeOfDaySec = -1;
  let midnightRolloverCount = 0;
  let dayOffsetMs = 0;

  for (const fix of flight.fixes) {
    if (requireValid && !fix.valid) continue;
    if (!Number.isFinite(fix.latitude) || !Number.isFinite(fix.longitude)) continue;

    const gpsValid = fix.gpsAltitude !== null && Number.isFinite(fix.gpsAltitude);
    const baroValid =
      fix.pressureAltitude !== null &&
      Number.isFinite(fix.pressureAltitude) &&
      fix.pressureAltitude >= MIN_VALID_BARO_M &&
      fix.pressureAltitude <= MAX_VALID_BARO_M;
    if (!gpsValid && !baroValid) continue;

    const timeParts = fix.time ? fix.time.split(":") : [];
    const timeOfDaySec =
      timeParts.length === 3
        ? Number(timeParts[0]) * 3600 + Number(timeParts[1]) * 60 + Number(timeParts[2])
        : -1;
    let timestampMs = fix.timestamp + dayOffsetMs;
    if (
      timeOfDaySec >= 0 &&
      previousTimeOfDaySec >= 0 &&
      timeOfDaySec + 43_200 < previousTimeOfDaySec
    ) {
      midnightRolloverCount += 1;
      if (timestampMs <= previousTimestampMs) {
        dayOffsetMs += DAY_MS;
        timestampMs = fix.timestamp + dayOffsetMs;
      }
    }
    if (timeOfDaySec >= 0) previousTimeOfDaySec = timeOfDaySec;

    if (timestampMs <= previousTimestampMs) continue;
    previousTimestampMs = timestampMs;

    const rawGps = gpsValid ? fix.gpsAltitude! : null;
    const rawBaro = baroValid ? fix.pressureAltitude! : null;
    const altitude =
      rawGps !== null && (rawGps !== 0 || rawBaro === null || rawBaro <= 50)
        ? rawGps
        : (rawBaro ?? rawGps ?? 0);

    if (rawBaro !== null) pressureCount += 1;
    fixes.push({
      timestampMs,
      latitude: fix.latitude,
      longitude: fix.longitude,
      altitude,
      pressureAltitude: rawBaro,
    });
  }

  return {
    fixes,
    hasPressureAltitude: fixes.length > 0 && pressureCount > fixes.length / 2,
    wind: extractLoggedWind([...flight.dataRecords, ...flight.fixes]),
    midnightRolloverCount,
  };
}

/** Extracts raw valid fixes, pressure-altitude usability, and logged wind readings from
 *  `.igc` text without trimming or decimating (useful for server upload pipelines). */
export function extractIgcFixes(igcText: string): ExtractedIgcTrack {
  let flight: IGCParser.IGCFile;
  try {
    flight = IGCParser.parse(igcText, { lenient: true });
  } catch (cause) {
    throw new IgcParseError(
      `Unable to parse IGC file: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
  return extractFixesFromParsedFlight(flight);
}

/** Parses any `.igc` text into a FlightTrackFile v2, structured IGC metadata, and
 *  FlightSummary. Cleanly handles UTC midnight rollovers, invalid/zero baro channels,
 *  G-record detection, and optional ground trimming. */
export function parseIgcToTrackFile(
  igcText: string,
  id = "igc-flight",
  options: ParseIgcOptions = {},
): ParsedIgcFlight {
  const lines = igcText.split(/\r?\n/);
  let flight: IGCParser.IGCFile;
  try {
    flight = IGCParser.parse(igcText, { lenient: true });
  } catch (cause) {
    throw new IgcParseError(
      `Unable to parse IGC file: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }

  const {
    fixes: rawFixes,
    wind: windReadings,
    midnightRolloverCount,
  } = extractFixesFromParsedFlight(flight);

  if (rawFixes.length < 2) {
    throw new IgcParseError("IGC file contains fewer than 2 valid B-record fixes.");
  }

  const workingFixes = options.trimGround ? (trimGroundFixes(rawFixes) ?? rawFixes) : rawFixes;
  const baroAltitudes = filledPressureAltitudes(workingFixes);
  const hasBaroAltitude = baroAltitudes !== null;

  const startMs = workingFixes[0].timestampMs;
  const endMs = workingFixes[workingFixes.length - 1].timestampMs;
  const points = decimateFixes(workingFixes, options.maxPoints ?? DEFAULT_MAX_POINTS);
  const baroByFix = baroAltitudes
    ? new Map(workingFixes.map((fix, idx) => [fix, baroAltitudes[idx]]))
    : null;

  const seconds: number[] = [];
  const longitudes: number[] = [];
  const latitudes: number[] = [];
  const altitudes: number[] = [];
  const altitudesBaro: number[] | null = baroByFix ? [] : null;

  let previousSecond = -1;
  for (const fix of points) {
    const second = Math.round((fix.timestampMs - startMs) / 1000);
    if (second <= previousSecond) continue;
    previousSecond = second;
    seconds.push(second);
    longitudes.push(roundTo(fix.longitude, 5));
    latitudes.push(roundTo(fix.latitude, 5));
    altitudes.push(Math.round(fix.altitude));
    altitudesBaro?.push(Math.round(baroByFix?.get(fix) ?? fix.altitude));
  }

  const track: FlightTrackFile = {
    version: FLIGHT_TRACK_VERSION,
    id,
    startMs,
    seconds,
    longitudes,
    latitudes,
    altitudes,
    altitudesBaro,
    wind: flownWind(windReadings, startMs, endMs),
  };

  const gRecordLineCount = countGRecordLines(lines);
  const hasGRecord =
    gRecordLineCount > 0 || Boolean(flight.security && flight.security.trim().length > 0);
  const pilot = flight.pilot?.trim() || fallbackHeader(lines, /^H[FP]PLT[^:]*:(.+)$/i);
  const glider = flight.gliderType?.trim() || fallbackHeader(lines, /^H[FP]GTY[^:]*:(.+)$/i);
  const gliderId =
    flight.registration?.trim() ||
    flight.callsign?.trim() ||
    fallbackHeader(lines, /^H[FP]GID[^:]*:(.+)$/i);
  const date = flight.date || new Date(startMs).toISOString().slice(0, 10);
  const logger = formatLogger(flight);
  const site = flight.site?.trim() || fallbackHeader(lines, /^H[FP]SIT[^:]*:(.+)$/i);

  const metadata: IgcMetadata = {
    pilot,
    glider,
    gliderId,
    date,
    logger,
    site,
    hasGRecord,
    gRecordLineCount,
    fixCount: rawFixes.length,
    trackFixCount: track.seconds.length,
    hasBaroAltitude,
    midnightRolloverCount,
  };

  const summary = summarizeFlightTrack(track, {
    pilotName: pilot ?? "Pilot",
    wing: glider,
    flightDate: date,
    siteName: site,
  });

  return { track, metadata, summary };
}
