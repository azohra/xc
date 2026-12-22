import {
  bearingDegrees,
  FEET_PER_METER,
  geodesicDestinationPoint,
  haversineDistanceKm,
  KM_PER_NAUTICAL_MILE,
  METERS_PER_FOOT,
  roundTo,
} from "@azohra/xc.core";
import { filterAirspaceCollection, normalizeAirspaceFeature } from "./prisms.js";
import type {
  AirspaceCategory,
  AirspaceZoneCollection,
  AirspaceZoneFeature,
  AirspaceZoneProperties,
  OpenAirExportOptions,
  OpenAirParseOptions,
  RawAirspaceCollection,
} from "./types.js";

const DEFAULT_CIRCLE_SEGMENTS = 64;
const DEFAULT_ARC_STEP_DEG = 5;
const UNLIMITED_ALTITUDE_M = 18_288; // FL600

// Matches one OpenAir latitude or longitude token in DD:MM:SS(.s), DD:MM.mmm, or DD.ddd form,
// with either trailing or leading hemisphere letter (N/S/E/W).
const AXIS_PATTERN =
  /(?:([NSEW])\s*)?(\d{1,3}(?:\.\d+)?)(?::(\d{1,2}(?:\.\d+)?))?(?::(\d{1,2}(?:\.\d+)?))?(?:\s*([NSEW]))?/gi;

/** Parses an OpenAir coordinate string (e.g. `51:30:00.0N 109:15:00.0W`, `51:30.5 N 109:15.25 W`,
 *  or `51.5N 109.25W`) into `[longitude, latitude]`, or null if invalid. */
export function parseOpenAirCoord(text: string): [number, number] | null {
  const cleaned = text.trim();
  if (!cleaned) return null;

  AXIS_PATTERN.lastIndex = 0;
  let lat: number | null = null;
  let lon: number | null = null;
  let match: RegExpExecArray | null;

  while ((match = AXIS_PATTERN.exec(cleaned)) !== null) {
    const hemi = (match[1] ?? match[5] ?? "").toUpperCase();
    if (!hemi) continue;
    const deg = Number(match[2]);
    const min = match[3] !== undefined ? Number(match[3]) : 0;
    const sec = match[4] !== undefined ? Number(match[4]) : 0;
    if (!Number.isFinite(deg) || !Number.isFinite(min) || !Number.isFinite(sec)) return null;
    const decimal = deg + min / 60 + sec / 3600;
    if (hemi === "N" || hemi === "S") {
      lat = hemi === "S" ? -decimal : decimal;
    } else if (hemi === "E" || hemi === "W") {
      lon = hemi === "W" ? -decimal : decimal;
    }
  }

  if (lat === null || lon === null) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return [roundTo(lon, 6), roundTo(lat, 6)];
}

/** The number of the first metre value (`1500M`, `1500M AGL`) in an upper-cased altitude, unless
 *  a feet value comes first: `2500MSL` names a datum, not metres, so its number is in feet.
 *  Scans digit run by digit run: a single regex would rescan long runs quadratically. */
function findMeters(upper: string): number | null {
  for (const run of upper.matchAll(/\d+/g)) {
    let end = run.index + run[0].length;
    end += /^\.\d+/.exec(upper.slice(end))?.[0].length ?? 0;
    const unit = upper.slice(end).trimStart();
    if (/^A?MSL\b/.test(unit)) return null;
    if (/^M(?:\b|AGL|A?MSL)/.test(unit)) return Number(upper.slice(run.index, end));
  }
  return null;
}

/** Parses an OpenAir altitude string (`SFC`, `GND`, `UNL`, `FL125`, `4500FT MSL`, `2500MSL`,
 *  `1500M AGL`; feet unless the number carries an `M` of its own) into metres MSL (adding `defaultGroundBaselineM` for AGL limits). */
export function parseOpenAirAltitudeM(raw: string, defaultGroundBaselineM = 0): number {
  const upper = raw.trim().toUpperCase();
  if (!upper || upper === "GND" || upper === "SFC" || upper === "0" || upper === "0FT") {
    return defaultGroundBaselineM > 0 && upper === "GND" ? defaultGroundBaselineM : 0;
  }
  if (upper.startsWith("UNL")) return UNLIMITED_ALTITUDE_M;

  const flMatch = /^FL\s*(\d+(?:\.\d+)?)/.exec(upper);
  if (flMatch) {
    return Math.round(Number(flMatch[1]) * 100 * METERS_PER_FOOT);
  }

  // The datum may follow its number or unit directly: `700AGL`, `700FTAGL`, `300MAGL`.
  const isAgl = /(?:\b|\d|\dM|FT)(?:AGL|GND|SFC)\b/.test(upper);
  const base = isAgl ? defaultGroundBaselineM : 0;

  const meters = findMeters(upper);
  if (meters !== null && !upper.includes("FT")) {
    return Math.round(base + meters);
  }

  // Any other number is in feet, whatever unit follows it.
  const feetMatch = /\d+(?:\.\d+)?/.exec(upper);
  if (feetMatch) {
    return Math.round(base + Number(feetMatch[0]) * METERS_PER_FOOT);
  }

  return 0;
}

function appendVertex(ring: [number, number][], point: [number, number]): void {
  const prev = ring.at(-1);
  if (prev && Math.abs(prev[0] - point[0]) < 1e-6 && Math.abs(prev[1] - point[1]) < 1e-6) {
    return;
  }
  ring.push(point);
}

function sampleArc(
  center: readonly [number, number],
  radiusStartKm: number,
  radiusEndKm: number,
  startDeg: number,
  endDeg: number,
  direction: "+" | "-",
  stepDeg: number,
): [number, number][] {
  const rawSweep =
    direction === "+"
      ? (((endDeg - startDeg) % 360) + 360) % 360
      : (((startDeg - endDeg) % 360) + 360) % 360;
  const sweep = rawSweep < 1e-6 ? 360 : rawSweep;
  const steps = Math.max(2, Math.ceil(sweep / Math.max(1, stepDeg)));
  const sign = direction === "+" ? 1 : -1;
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i += 1) {
    const frac = i / steps;
    const bearing = (((startDeg + sign * sweep * frac) % 360) + 360) % 360;
    const radiusKm = radiusStartKm + (radiusEndKm - radiusStartKm) * frac;
    const [lon, lat] = geodesicDestinationPoint(center, bearing, radiusKm);
    pts.push([roundTo(lon, 6), roundTo(lat, 6)]);
  }
  return pts;
}

type OpenAirDraft = {
  zoneClass: string;
  name: string;
  floorRaw?: string;
  ceilingRaw?: string;
  floorM: number;
  ceilingM: number;
  weekdayOnly: boolean;
  transponderRequired: boolean;
  ring: [number, number][];
};

function stripInlineComment(line: string): string {
  const starIdx = line.indexOf("*");
  return (starIdx >= 0 ? line.slice(0, starIdx) : line).trim();
}

function finalizeDraft(draft: OpenAirDraft, index: number): AirspaceZoneFeature | null {
  if (draft.ring.length < 3) return null;
  const ring = [...draft.ring];
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (Math.abs(first[0] - last[0]) > 1e-6 || Math.abs(first[1] - last[1]) > 1e-6) {
    ring.push([first[0], first[1]]);
  }
  if (ring.length < 4) return null;

  const upperName = draft.name.toUpperCase();
  const transponderRequired =
    draft.transponderRequired || upperName.includes("TRSP") || upperName.includes("TSP RQ");

  return normalizeAirspaceFeature(
    {
      type: "Feature",
      properties: {
        name: draft.name || `Airspace ${index + 1}`,
        zoneClass: draft.zoneClass,
        floorM: draft.floorM,
        ceilingM: draft.ceilingM,
        floorRaw: draft.floorRaw,
        ceilingRaw: draft.ceilingRaw,
        weekdayOnly: draft.weekdayOnly,
        transponderRequired,
      },
      geometry: {
        type: "Polygon",
        coordinates: [ring],
      },
    },
    index,
  );
}

/** Pure TypeScript OpenAir `.air` parser supporting `AC`, `AN`, `AL`, `AH`, `DP`,
 *  `V X=`, `V D=`, `DC`, `DA`, and `DB` directives, returning a normalized
 *  `AirspaceZoneCollection`. */
export function parseOpenAir(
  text: string,
  options: OpenAirParseOptions = {},
): AirspaceZoneCollection {
  const circleSegments = Math.max(8, Math.round(options.circleSegments ?? DEFAULT_CIRCLE_SEGMENTS));
  const arcStepDeg = Math.max(1, options.arcStepDeg ?? DEFAULT_ARC_STEP_DEG);
  const groundBaselineM = options.defaultGroundBaselineM ?? 0;

  const features: AirspaceZoneFeature[] = [];
  let current: OpenAirDraft | null = null;
  let center: [number, number] | null = null;
  let direction: "+" | "-" = "+";

  const flush = () => {
    if (!current) return;
    const feature = finalizeDraft(current, features.length);
    if (feature) features.push(feature);
    current = null;
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith("*")) {
      if (current) {
        if (/weekday|mon\s*[-–]\s*fri/i.test(trimmed)) {
          current.weekdayOnly = true;
        }
        if (/trsp|transponder/i.test(trimmed)) {
          current.transponderRequired = true;
        }
      }
      continue;
    }

    const line = stripInlineComment(trimmed);
    if (!line) continue;

    const directiveMatch = /^([A-Z]{1,2})\s/i.exec(line);
    if (!directiveMatch) continue;
    const code = directiveMatch[1].toUpperCase();
    const arg = line.slice(directiveMatch[0].length).trim();
    // A stray line terminator inside the argument marks a malformed line.
    if (/[\r\u2028\u2029]/.test(arg)) continue;

    switch (code) {
      case "AC": {
        flush();
        direction = "+";
        current = {
          zoneClass: arg.toUpperCase(),
          name: "",
          floorM: 0,
          ceilingM: UNLIMITED_ALTITUDE_M,
          weekdayOnly: false,
          transponderRequired: false,
          ring: [],
        };
        break;
      }
      case "AN": {
        if (current) {
          current.name = arg;
          if (/trsp|tsp\s*rq|transponder/i.test(arg)) {
            current.transponderRequired = true;
          }
        }
        break;
      }
      case "AL": {
        if (current) {
          current.floorRaw = arg;
          current.floorM = parseOpenAirAltitudeM(arg, groundBaselineM);
        }
        break;
      }
      case "AH": {
        if (current) {
          current.ceilingRaw = arg;
          current.ceilingM = parseOpenAirAltitudeM(arg, groundBaselineM);
        }
        break;
      }
      case "DP": {
        if (current) {
          const coord = parseOpenAirCoord(arg);
          if (coord) appendVertex(current.ring, coord);
        }
        break;
      }
      case "V": {
        const assignMatch = /^([A-Z])\s*=/i.exec(arg);
        if (!assignMatch) break;
        const variable = assignMatch[1].toUpperCase();
        const value = arg.slice(assignMatch[0].length).trim();
        if (variable === "X") {
          const parsed = parseOpenAirCoord(value);
          if (parsed) center = parsed;
        } else if (variable === "D") {
          direction = value.startsWith("-") ? "-" : "+";
        }
        break;
      }
      case "DC": {
        if (!current || !center) break;
        const radiusNm = Number(arg);
        if (!Number.isFinite(radiusNm) || radiusNm <= 0) break;
        const radiusKm = radiusNm * KM_PER_NAUTICAL_MILE;
        const step = 360 / circleSegments;
        const sign = direction === "+" ? 1 : -1;
        for (let i = 0; i <= circleSegments; i += 1) {
          const bearing = (((sign * i * step) % 360) + 360) % 360;
          const [lon, lat] = geodesicDestinationPoint(center, bearing, radiusKm);
          appendVertex(current.ring, [roundTo(lon, 6), roundTo(lat, 6)]);
        }
        break;
      }
      case "DA": {
        if (!current || !center) break;
        const parts = arg.split(",").map((part) => Number(part.trim()));
        if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) break;
        const [radiusNm, startDeg, endDeg] = parts;
        if (radiusNm <= 0) break;
        const radiusKm = radiusNm * KM_PER_NAUTICAL_MILE;
        const arcPoints = sampleArc(
          center,
          radiusKm,
          radiusKm,
          startDeg,
          endDeg,
          direction,
          arcStepDeg,
        );
        for (const pt of arcPoints) appendVertex(current.ring, pt);
        break;
      }
      case "DB": {
        if (!current || !center) break;
        const commaIdx = arg.indexOf(",");
        if (commaIdx < 0) break;
        const startCoord = parseOpenAirCoord(arg.slice(0, commaIdx));
        const endCoord = parseOpenAirCoord(arg.slice(commaIdx + 1));
        if (!startCoord || !endCoord) break;

        const centerPt = { latitude: center[1], longitude: center[0] };
        const startPt = { latitude: startCoord[1], longitude: startCoord[0] };
        const endPt = { latitude: endCoord[1], longitude: endCoord[0] };
        const startDeg = bearingDegrees(centerPt, startPt);
        const endDeg = bearingDegrees(centerPt, endPt);
        const radiusStartKm = haversineDistanceKm(centerPt, startPt);
        const radiusEndKm = haversineDistanceKm(centerPt, endPt);

        const arcPoints = sampleArc(
          center,
          radiusStartKm,
          radiusEndKm,
          startDeg,
          endDeg,
          direction,
          arcStepDeg,
        );
        if (arcPoints.length > 0) {
          arcPoints[0] = startCoord;
          arcPoints[arcPoints.length - 1] = endCoord;
        }
        for (const pt of arcPoints) appendVertex(current.ring, pt);
        break;
      }
      default:
        break;
    }
  }

  flush();

  return {
    type: "FeatureCollection",
    features,
  };
}

/** Formats WGS84 coordinates into OpenAir `DD:MM:SS.SN DDD:MM:SS.SW` notation
 *  using integer tenths-of-arcsecond arithmetic so 60.0" carry is exact. */
export function formatOpenAirCoord(latitude: number, longitude: number): string {
  const formatAxis = (value: number, posHemi: string, negHemi: string, degWidth: number) => {
    const hemi = value >= 0 ? posHemi : negHemi;
    const totalTenths = Math.round(Math.abs(value) * 36_000);
    const deg = Math.floor(totalTenths / 36_000);
    const remDeg = totalTenths % 36_000;
    const min = Math.floor(remDeg / 600);
    const remMin = remDeg % 600;
    const wholeSec = Math.floor(remMin / 10);
    const tenths = remMin % 10;
    return `${String(deg).padStart(degWidth, "0")}:${String(min).padStart(2, "0")}:${String(wholeSec).padStart(2, "0")}.${tenths}${hemi}`;
  };
  return `${formatAxis(latitude, "N", "S", 2)} ${formatAxis(longitude, "E", "W", 3)}`;
}

function openAirClassFor(props: AirspaceZoneProperties): string {
  const rawClass = props.zoneClass.trim().toUpperCase();
  const validClasses = new Set(["A", "B", "C", "D", "E", "F", "G", "R", "Q", "P", "W", "GP"]);
  if (props.category === "national_park") return "P";
  if (validClasses.has(rawClass)) return rawClass;
  const fallback: Record<AirspaceCategory, string> = {
    class_a_b: "B",
    class_c: "C",
    class_d: "D",
    cyr: "R",
    cyd: "Q",
    class_e: "E",
    transponder_e: "E",
    cya_hazard: "F",
    cya_soaring: "GP",
    national_park: "P",
  };
  return fallback[props.category];
}

function formatOpenAirLimit(meters: number, raw?: string): string {
  if (raw && raw.trim().length > 0) return raw.trim().toUpperCase();
  if (meters <= 0) return "SFC";
  const feet = Math.round(meters * FEET_PER_METER);
  return `${feet}FT MSL`;
}

/** Generates a valid OpenAir `.air` file filtered to the active corridor bounding box,
 *  weekday/weekend schedule, max floor, and optional National Park boundaries. */
export function generateFilteredOpenAir(
  airspaceGeoJson: AirspaceZoneCollection | RawAirspaceCollection,
  opts: OpenAirExportOptions,
): string {
  const filtered = filterAirspaceCollection(airspaceGeoJson, {
    dayMode: opts.dayMode,
    bounds: opts.bounds,
    includeNationalParks: opts.includeNationalParks ?? false,
    maxFloorM: opts.maxFloorM,
  });

  const lines: string[] = [
    `* ${opts.headerTitle ?? "Canadian Airspace (DAH Issue 324 — Filtered Export)"}`,
    `* Day Mode: ${opts.dayMode}`,
    `* Active Zones: ${filtered.features.length}`,
  ];
  if (opts.bounds) {
    lines.push(
      `* Bounds: W=${opts.bounds[0].toFixed(3)} S=${opts.bounds[1].toFixed(3)} E=${opts.bounds[2].toFixed(3)} N=${opts.bounds[3].toFixed(3)}`,
    );
  }
  lines.push("");

  for (const feature of filtered.features) {
    const props = feature.properties;
    const ac = openAirClassFor(props);
    const nameSuffix =
      props.transponderRequired &&
      !props.name.toUpperCase().includes("TRSP") &&
      !props.name.toUpperCase().includes("TSP RQ")
        ? " [TRSP REQ]"
        : "";
    const an = `${props.name}${nameSuffix}`;
    const al = formatOpenAirLimit(props.floorM, props.floorRaw);
    const ah =
      props.category === "national_park" && props.ceilingM <= 0
        ? "UNL"
        : formatOpenAirLimit(props.ceilingM, props.ceilingRaw);

    const polygons =
      feature.geometry.type === "Polygon"
        ? [feature.geometry.coordinates]
        : feature.geometry.coordinates;

    for (const rings of polygons) {
      const exterior = rings[0];
      if (!exterior || exterior.length < 3) continue;
      lines.push(`AC ${ac}`);
      lines.push(`AN ${an}`);
      lines.push(`AL ${al}`);
      lines.push(`AH ${ah}`);
      if (props.weekdayOnly) {
        lines.push("* Schedule: Weekday only (Mon-Fri)");
      }
      for (const vertex of exterior) {
        lines.push(`DP ${formatOpenAirCoord(vertex[1], vertex[0])}`);
      }
      const first = exterior[0];
      const last = exterior[exterior.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) {
        lines.push(`DP ${formatOpenAirCoord(first[1], first[0])}`);
      }
      lines.push("");
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}
