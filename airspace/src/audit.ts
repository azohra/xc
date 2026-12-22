import {
  bearingDegrees,
  civilTwilightMarginMinutes,
  computeSmoothedVario,
  geometryBounds,
  pointInPolygon,
  roundTo,
  shortestArcDelta,
  type FlightBounds,
  type FlightTrackFile,
  type XcRouteOverlay,
} from "@azohra/xc.core";
import { checkUsBorder, isInsideDomesticCanada } from "./border.js";
import {
  CLASS_B_CEILING_FT,
  CLASS_B_CEILING_M,
  filterAirspaceCollection,
  normalizeAirspaceCollection,
} from "./prisms.js";
import type {
  AirspaceAuditResult,
  AirspaceCategory,
  AirspaceDayMode,
  AirspaceEvent,
  AirspaceZoneCollection,
  AirspaceZoneFeature,
  CivilTwilightAudit,
  ClosureAudit,
  ComplianceCheckItem,
  ComplianceCheckStatus,
  HpacComplianceReport,
  RawAirspaceCollection,
  TowReleaseAudit,
} from "./types.js";

export { checkUsBorder, isInsideDomesticCanada };

export const HPAC_TOW_RELEASE_LIMIT_AGL_M = 1_000;
export const HPAC_TOW_WARN_MARGIN_AGL_M = 900;
export const HPAC_FAI_CLOSURE_LIMIT_M = 400;
export const CIVIL_TWILIGHT_WARN_MARGIN_MIN = 15;

const HARD_AIRSPACE_CATEGORIES = new Set<AirspaceCategory>([
  "cyr",
  "cyd",
  "class_a_b",
  "class_c",
  "class_d",
]);

/** Infers weekday vs weekend in the local flying day at takeoff longitude. */
export function inferDayModeForTrack(track: FlightTrackFile): AirspaceDayMode {
  const takeoffMs = track.startMs + (track.seconds[0] ?? 0) * 1000;
  const takeoffLng = track.longitudes[0] ?? -105;
  const approxOffsetHours = Math.round(takeoffLng / 15);
  const localDay = new Date(takeoffMs + approxOffsetHours * 3_600_000).getUTCDay();
  return localDay === 0 || localDay === 6 ? "weekend" : "weekday";
}

function pointInsideFeature(
  longitude: number,
  latitude: number,
  feature: AirspaceZoneFeature,
): boolean {
  const geom = feature.geometry;
  if (geom.type === "Polygon") {
    return pointInPolygon(longitude, latitude, geom.coordinates);
  }
  for (const poly of geom.coordinates) {
    if (pointInPolygon(longitude, latitude, poly)) return true;
  }
  return false;
}

type IndexedZone = {
  feature: AirspaceZoneFeature;
  bounds: FlightBounds;
  key: string;
};

type ActiveEventState = {
  zone: AirspaceZoneFeature;
  startSec: number;
  lastSec: number;
  sawGps: boolean;
  sawBaro: boolean;
  maxAltitudeM: number;
  maxExcursionM: number;
  peakLngLat: [number, number];
};

const EVENT_COALESCE_GAP_S = 10;

function finalizeEvent(state: ActiveEventState): AirspaceEvent {
  const { zone } = state;
  const props = zone.properties;
  return {
    startSec: state.startSec,
    endSec: state.lastSec,
    durationSec: Math.max(1, state.lastSec - state.startSec),
    name: props.name,
    zoneClass: props.zoneClass,
    category: props.category,
    altitudeSource: state.sawBaro && state.sawGps ? "both" : state.sawBaro ? "baro" : "gps",
    maxAltitudeM: Math.round(state.maxAltitudeM),
    maxExcursionM: Math.round(state.maxExcursionM),
    floorM: Math.round(props.floorM),
    ceilingM: Math.round(props.ceilingM),
    weekdayOnly: props.weekdayOnly,
    transponderRequired: props.transponderRequired,
    peakLngLat: state.peakLngLat,
  };
}

/** Checks every fix against active DAH 324 airspace polygons (both GPS and Baro),
 *  the Canadian 12,500 ft / 3,810 m Class B ceiling, the US border, and National Parks. */
export function auditAirspace(
  track: FlightTrackFile,
  airspaceGeoJson: AirspaceZoneCollection | RawAirspaceCollection,
  options: {
    dayMode?: AirspaceDayMode;
    classBCeilingM?: number;
  } = {},
): AirspaceAuditResult {
  const normalized = normalizeAirspaceCollection(airspaceGeoJson);
  const dayMode = options.dayMode ?? inferDayModeForTrack(track);
  const classBCeilingM = options.classBCeilingM ?? CLASS_B_CEILING_M;
  const classBCeilingFt = Math.round(classBCeilingM / 0.3048);

  const activeCollection = filterAirspaceCollection(normalized, {
    dayMode,
    includeNationalParks: true,
  });

  const indexed: IndexedZone[] = activeCollection.features.map((feature, index) => ({
    feature,
    bounds: geometryBounds(feature.geometry),
    key: `${feature.properties.id ?? index}:${feature.properties.name}`,
  }));

  const count = track.seconds.length;
  const openEvents = new Map<string, ActiveEventState>();
  const finishedEvents: AirspaceEvent[] = [];

  let maxGpsAltitudeM = Number.NEGATIVE_INFINITY;
  let maxBaroAltitudeM: number | null = track.altitudesBaro ? Number.NEGATIVE_INFINITY : null;
  let maxClassBExcursionGpsM = 0;
  let maxClassBExcursionBaroM: number | null = track.altitudesBaro ? 0 : null;
  let secondsAboveClassB = 0;

  let usBorderCrossed = false;
  let usBorderFirstCrossingSec: number | null = null;
  let usBorderLabel: string | null = null;
  let landingInUs = false;

  let takeoffInPark: string | null = null;
  let landingInPark: string | null = null;

  for (let index = 0; index < count; index += 1) {
    const sec = track.seconds[index];
    const lng = track.longitudes[index];
    const lat = track.latitudes[index];
    const gpsM = track.altitudes[index];
    const baroM = track.altitudesBaro ? track.altitudesBaro[index] : null;
    const stepSec = index > 0 ? Math.max(0, sec - track.seconds[index - 1]) : 0;

    if (gpsM > maxGpsAltitudeM) maxGpsAltitudeM = gpsM;
    if (baroM !== null && maxBaroAltitudeM !== null && baroM > maxBaroAltitudeM) {
      maxBaroAltitudeM = baroM;
    }

    const gpsOverClassB = gpsM - classBCeilingM;
    const baroOverClassB = baroM !== null ? baroM - classBCeilingM : Number.NEGATIVE_INFINITY;
    if (gpsOverClassB > maxClassBExcursionGpsM) maxClassBExcursionGpsM = gpsOverClassB;
    if (
      baroM !== null &&
      maxClassBExcursionBaroM !== null &&
      baroOverClassB > maxClassBExcursionBaroM
    ) {
      maxClassBExcursionBaroM = baroOverClassB;
    }
    if (gpsOverClassB > 0 || baroOverClassB > 0) {
      secondsAboveClassB += stepSec > 0 ? stepSec : 1;
    }

    const border = checkUsBorder(lat, lng);
    if (border) {
      if (!usBorderCrossed) {
        usBorderCrossed = true;
        usBorderFirstCrossingSec = sec;
        usBorderLabel = border;
      }
      if (index === count - 1) landingInUs = true;
    }

    const matchedKeys = new Set<string>();
    for (const item of indexed) {
      const [west, south, east, north] = item.bounds;
      if (lng < west || lng > east || lat < south || lat > north) continue;
      if (!pointInsideFeature(lng, lat, item.feature)) continue;

      const props = item.feature.properties;
      const isPark = props.category === "national_park";
      if (isPark) {
        if (index === 0 && !takeoffInPark) takeoffInPark = props.name;
        if (index === count - 1 && !landingInPark) landingInPark = props.name;
      }

      const gpsInside = isPark || (gpsM >= props.floorM && gpsM <= props.ceilingM);
      const baroInside =
        baroM !== null && (isPark || (baroM >= props.floorM && baroM <= props.ceilingM));
      if (!gpsInside && !baroInside) continue;

      matchedKeys.add(item.key);
      const refAlt = Math.max(
        gpsInside ? gpsM : Number.NEGATIVE_INFINITY,
        baroInside ? baroM! : Number.NEGATIVE_INFINITY,
      );
      const excursion = isPark ? 0 : Math.max(0, refAlt - props.floorM);

      const existing = openEvents.get(item.key);
      if (existing && sec - existing.lastSec <= EVENT_COALESCE_GAP_S) {
        existing.lastSec = sec;
        existing.sawGps ||= gpsInside;
        existing.sawBaro ||= baroInside;
        if (refAlt > existing.maxAltitudeM) {
          existing.maxAltitudeM = refAlt;
          existing.peakLngLat = [lng, lat];
        }
        if (excursion > existing.maxExcursionM) {
          existing.maxExcursionM = excursion;
        }
      } else {
        if (existing) finishedEvents.push(finalizeEvent(existing));
        openEvents.set(item.key, {
          zone: item.feature,
          startSec: sec,
          lastSec: sec,
          sawGps: gpsInside,
          sawBaro: baroInside,
          maxAltitudeM: refAlt,
          maxExcursionM: excursion,
          peakLngLat: [lng, lat],
        });
      }
    }

    for (const [key, state] of openEvents) {
      if (!matchedKeys.has(key) && sec - state.lastSec > EVENT_COALESCE_GAP_S) {
        finishedEvents.push(finalizeEvent(state));
        openEvents.delete(key);
      }
    }
  }

  for (const state of openEvents.values()) {
    finishedEvents.push(finalizeEvent(state));
  }
  finishedEvents.sort((a, b) => a.startSec - b.startSec || a.name.localeCompare(b.name));

  const hardIncursions = finishedEvents.filter((event) =>
    HARD_AIRSPACE_CATEGORIES.has(event.category),
  );
  const transponderEIncursions = finishedEvents.filter(
    (event) => event.category === "transponder_e",
  );
  const cyaHazardEvents = finishedEvents.filter((event) => event.category === "cya_hazard");
  const cyaSoaringEvents = finishedEvents.filter((event) => event.category === "cya_soaring");
  const nationalParkEvents = finishedEvents.filter((event) => event.category === "national_park");
  const parksOverflown = [...new Set(nationalParkEvents.map((event) => event.name))];

  const classBCompliant =
    maxClassBExcursionGpsM <= 0 &&
    (maxClassBExcursionBaroM === null || maxClassBExcursionBaroM <= 0);
  const compliant =
    hardIncursions.length === 0 &&
    transponderEIncursions.length === 0 &&
    classBCompliant &&
    !usBorderCrossed;

  return {
    dayMode,
    checkedZones: normalized.features.length,
    activeZones: activeCollection.features.length,
    events: finishedEvents,
    hardIncursions,
    transponderEIncursions,
    cyaHazardEvents,
    cyaSoaringEvents,
    nationalParkEvents,
    parksOverflown,
    takeoffInPark,
    landingInPark,
    classBCeilingM,
    classBCeilingFt: classBCeilingM === CLASS_B_CEILING_M ? CLASS_B_CEILING_FT : classBCeilingFt,
    maxGpsAltitudeM: Number.isFinite(maxGpsAltitudeM) ? Math.round(maxGpsAltitudeM) : 0,
    maxBaroAltitudeM:
      maxBaroAltitudeM !== null && Number.isFinite(maxBaroAltitudeM)
        ? Math.round(maxBaroAltitudeM)
        : null,
    maxClassBExcursionGpsM: Math.round(maxClassBExcursionGpsM),
    maxClassBExcursionBaroM:
      maxClassBExcursionBaroM !== null ? Math.round(maxClassBExcursionBaroM) : null,
    secondsAboveClassB: Math.round(secondsAboveClassB),
    classBCompliant,
    usBorderCrossed,
    usBorderFirstCrossingSec,
    usBorderLabel,
    landingInUs,
    compliant,
  };
}

/** Detects a tow-launch ascent & release notch in the initial 15 minutes of flight
 *  and checks release AGL against HPAC / FAI Section 7D's 1,000 m AGL limit. */
export function detectTowRelease(
  track: FlightTrackFile,
  options: {
    launchGroundElevationM?: number;
    isTow?: boolean;
    limitAglM?: number;
  } = {},
): TowReleaseAudit {
  const limitAglM = options.limitAglM ?? HPAC_TOW_RELEASE_LIMIT_AGL_M;
  const count = track.seconds.length;
  if (count < 2) {
    return {
      evaluated: false,
      detected: false,
      groundElevationM: options.launchGroundElevationM ?? track.altitudes[0] ?? 0,
      releaseSec: null,
      releaseAltitudeM: null,
      releaseAglM: null,
      baroReleaseAglM: null,
      limitAglM,
      compliant: true,
    };
  }

  let minInitialAlt = track.altitudes[0];
  let minInitialBaro = track.altitudesBaro ? track.altitudesBaro[0] : null;
  const firstSec = track.seconds[0];
  for (let index = 1; index < count && track.seconds[index] - firstSec <= 30; index += 1) {
    if (track.altitudes[index] < minInitialAlt) minInitialAlt = track.altitudes[index];
    if (
      track.altitudesBaro &&
      minInitialBaro !== null &&
      track.altitudesBaro[index] < minInitialBaro
    ) {
      minInitialBaro = track.altitudesBaro[index];
    }
  }
  const groundElevationM = options.launchGroundElevationM ?? minInitialAlt;

  if (options.isTow === false) {
    return {
      evaluated: false,
      detected: false,
      groundElevationM: roundTo(groundElevationM, 1),
      releaseSec: null,
      releaseAltitudeM: null,
      releaseAglM: null,
      baroReleaseAglM: null,
      limitAglM,
      compliant: true,
    };
  }

  const vario = computeSmoothedVario(track, 3);
  const towWindowEndSec = firstSec + 900;
  let windowEndIndex = count - 1;
  for (let index = 0; index < count; index += 1) {
    if (track.seconds[index] > towWindowEndSec) {
      windowEndIndex = index;
      break;
    }
  }

  let peakIndex = 0;
  let peakAlt = track.altitudes[0];
  let releaseIndex = -1;
  let lowVarioSinceSec: number | null = null;
  let cumulativeTurnDeg = 0;
  let prevBearing: number | null = null;

  for (let index = 1; index <= windowEndIndex; index += 1) {
    const alt = track.altitudes[index];
    const sec = track.seconds[index];
    if (alt >= peakAlt) {
      peakAlt = alt;
      peakIndex = index;
      lowVarioSinceSec = null;
    }

    if (index >= 2) {
      const b = bearingDegrees(
        { latitude: track.latitudes[index - 1], longitude: track.longitudes[index - 1] },
        { latitude: track.latitudes[index], longitude: track.longitudes[index] },
      );
      if (prevBearing !== null) {
        cumulativeTurnDeg += Math.abs(shortestArcDelta(prevBearing, b));
      }
      prevBearing = b;
    }

    const gainSoFar = peakAlt - groundElevationM;
    if (gainSoFar < 50) continue;

    if (alt <= peakAlt - 8) {
      releaseIndex = peakIndex;
      break;
    }

    if (vario[index] <= 0.1) {
      lowVarioSinceSec ??= sec;
      if (sec - lowVarioSinceSec >= 6) {
        releaseIndex = peakIndex;
        break;
      }
    } else {
      lowVarioSinceSec = null;
    }

    const elapsedClimbS = Math.max(1, track.seconds[peakIndex] - firstSec);
    if (gainSoFar >= 100 && gainSoFar / elapsedClimbS >= 1.5 && cumulativeTurnDeg >= 270) {
      releaseIndex = peakIndex;
      break;
    }
  }

  if (releaseIndex < 0 && options.isTow === true && peakAlt - groundElevationM >= 50) {
    releaseIndex = peakIndex;
  }

  if (releaseIndex < 0) {
    return {
      evaluated: options.isTow === true,
      detected: false,
      groundElevationM: roundTo(groundElevationM, 1),
      releaseSec: null,
      releaseAltitudeM: null,
      releaseAglM: null,
      baroReleaseAglM: null,
      limitAglM,
      compliant: true,
    };
  }

  const climbDurationS = Math.max(1, track.seconds[releaseIndex] - firstSec);
  const releaseAltitudeM = track.altitudes[releaseIndex];
  const releaseAglM = releaseAltitudeM - groundElevationM;
  const avgClimbMs = releaseAglM / climbDurationS;
  const baroReleaseAglM =
    track.altitudesBaro && minInitialBaro !== null
      ? roundTo(track.altitudesBaro[releaseIndex] - minInitialBaro, 1)
      : null;

  const avgTurnRateDegS = cumulativeTurnDeg / climbDurationS;
  const looksLikeTow =
    options.isTow === true || (releaseAglM >= 100 && avgClimbMs >= 1.8 && avgTurnRateDegS < 5);

  if (!looksLikeTow) {
    return {
      evaluated: false,
      detected: false,
      groundElevationM: roundTo(groundElevationM, 1),
      releaseSec: null,
      releaseAltitudeM: null,
      releaseAglM: null,
      baroReleaseAglM: null,
      limitAglM,
      compliant: true,
    };
  }

  const gpsCompliant = releaseAglM <= limitAglM;
  const baroCompliant = baroReleaseAglM === null || baroReleaseAglM <= limitAglM;

  return {
    evaluated: true,
    detected: true,
    groundElevationM: roundTo(groundElevationM, 1),
    releaseSec: track.seconds[releaseIndex],
    releaseAltitudeM: roundTo(releaseAltitudeM, 1),
    releaseAglM: roundTo(releaseAglM, 1),
    baroReleaseAglM,
    limitAglM,
    compliant: gpsCompliant && baroCompliant,
  };
}

function isClosedRouteType(routeType: string): boolean {
  const lower = routeType.toLowerCase();
  return (
    lower.includes("triangle") ||
    lower.includes("closed") ||
    lower.includes("out & return") ||
    lower.includes("out-and-return") ||
    lower.includes("o&r")
  );
}

export type AuditTrackComplianceOptions = {
  dayMode?: AirspaceDayMode;
  launchGroundElevationM?: number;
  hasGRecord?: boolean;
  gRecordLineCount?: number;
  isTow?: boolean;
  xcOverlay?: XcRouteOverlay | null;
  towLimitAglM?: number;
  classBCeilingM?: number;
  faiClosureLimitM?: number;
};

/** Full HPAC / FAI Section 7D compliance audit for a Canadian paragliding track:
 *  tow release height (<= 1,000 m AGL), DAH 324 airspace polygons (GPS & Baro),
 *  12,500 ft / 3,810 m Class B ceiling, 49th parallel / US border, National Parks,
 *  400 m closed-circuit closure, civil twilight landing margin, and IGC G-record. */
export function auditTrackCompliance(
  track: FlightTrackFile,
  airspaceGeoJson: AirspaceZoneCollection | RawAirspaceCollection,
  opts: AuditTrackComplianceOptions = {},
): HpacComplianceReport {
  const dayMode = opts.dayMode ?? inferDayModeForTrack(track);
  const flightDate = new Date(track.startMs + (track.seconds[0] ?? 0) * 1000)
    .toISOString()
    .slice(0, 10);

  const towRelease = detectTowRelease(track, {
    launchGroundElevationM: opts.launchGroundElevationM,
    isTow: opts.isTow,
    limitAglM: opts.towLimitAglM,
  });
  const launchMethod: "tow" | "foot" | "unknown" =
    opts.isTow === true || towRelease.detected ? "tow" : opts.isTow === false ? "foot" : "unknown";

  const airspace = auditAirspace(track, airspaceGeoJson, {
    dayMode,
    classBCeilingM: opts.classBCeilingM,
  });

  const closureLimitM = opts.faiClosureLimitM ?? HPAC_FAI_CLOSURE_LIMIT_M;
  let closure: ClosureAudit = {
    applicable: false,
    routeType: opts.xcOverlay?.routeType ?? null,
    gapM: null,
    limitM: closureLimitM,
    closed: null,
  };
  if (
    opts.xcOverlay &&
    (opts.xcOverlay.closingGap !== null || isClosedRouteType(opts.xcOverlay.routeType))
  ) {
    const gapM =
      opts.xcOverlay.closingGapM !== undefined && opts.xcOverlay.closingGapM !== null
        ? Math.round(opts.xcOverlay.closingGapM)
        : opts.xcOverlay.closingGap
          ? Math.round(opts.xcOverlay.closingGap.distanceKm * 1000)
          : 0;
    closure = {
      applicable: true,
      routeType: opts.xcOverlay.routeType,
      gapM,
      limitM: closureLimitM,
      closed: gapM <= closureLimitM,
    };
  }

  const lastIndex = Math.max(0, track.seconds.length - 1);
  const landingMs = track.startMs + (track.seconds[lastIndex] ?? 0) * 1000;
  const landingLat = track.latitudes[lastIndex] ?? 0;
  const landingLng = track.longitudes[lastIndex] ?? 0;
  const twilight = civilTwilightMarginMinutes(landingMs, landingLat, landingLng);
  const civilTwilight: CivilTwilightAudit = {
    landingMs,
    civilDuskMs: twilight.civilDuskMs,
    marginMin: Number.isFinite(twilight.marginMin)
      ? roundTo(twilight.marginMin, 1)
      : twilight.marginMin,
    solarElevationDeg: roundTo(twilight.solarElevationDeg, 2),
    polarTwilight: twilight.polarTwilight,
    compliant:
      twilight.polarTwilight || (twilight.solarElevationDeg >= -6.0 && twilight.marginMin >= 0),
  };

  const checks: ComplianceCheckItem[] = [];

  if (towRelease.detected && towRelease.releaseAglM !== null) {
    const worstAglM = Math.max(
      towRelease.releaseAglM,
      towRelease.baroReleaseAglM ?? Number.NEGATIVE_INFINITY,
    );
    const status: ComplianceCheckStatus = !towRelease.compliant
      ? "fail"
      : worstAglM >= HPAC_TOW_WARN_MARGIN_AGL_M
        ? "warn"
        : "pass";
    checks.push({
      id: "tow-release",
      label: "Tow release height (≤ 1,000 m AGL)",
      status,
      summary: towRelease.compliant
        ? `Release at ${Math.round(towRelease.releaseAglM)} m AGL (${Math.round(towRelease.limitAglM - worstAglM)} m margin)`
        : `Exceeded 1,000 m AGL tow cap: release at ${Math.round(worstAglM)} m AGL`,
      detail:
        towRelease.baroReleaseAglM !== null
          ? `GPS ${Math.round(towRelease.releaseAglM)} m AGL · Baro ${Math.round(towRelease.baroReleaseAglM)} m AGL at T+${towRelease.releaseSec}s`
          : `GPS ${Math.round(towRelease.releaseAglM)} m AGL at T+${towRelease.releaseSec}s`,
    });
  } else {
    checks.push({
      id: "tow-release",
      label: "Tow release height (≤ 1,000 m AGL)",
      status: "info",
      summary:
        launchMethod === "foot"
          ? "Foot launch — tow limit not applicable"
          : "No tow release signature detected",
    });
  }

  const hardCount = airspace.hardIncursions.length + airspace.transponderEIncursions.length;
  if (hardCount > 0) {
    const names = [
      ...new Set([
        ...airspace.hardIncursions.map((e) => e.name),
        ...airspace.transponderEIncursions.map((e) => e.name),
      ]),
    ];
    checks.push({
      id: "airspace-hard",
      label: `DAH 324 controlled & restricted airspace (${dayMode})`,
      status: "fail",
      summary: `${hardCount} incursion${hardCount === 1 ? "" : "s"} (${names.slice(0, 3).join(", ")}${names.length > 3 ? "…" : ""})`,
      detail: [...airspace.hardIncursions, ...airspace.transponderEIncursions]
        .map(
          (e) =>
            `${e.name} [${e.zoneClass}/${e.altitudeSource}]: +${e.maxExcursionM} m for ${e.durationSec}s`,
        )
        .join("; "),
    });
  } else if (airspace.cyaHazardEvents.length > 0) {
    checks.push({
      id: "airspace-hard",
      label: `DAH 324 controlled & restricted airspace (${dayMode})`,
      status: "warn",
      summary: `Zero hard incursions; ${airspace.cyaHazardEvents.length} active CYA advisory transit(s)`,
      detail: airspace.cyaHazardEvents.map((e) => e.name).join(", "),
    });
  } else {
    checks.push({
      id: "airspace-hard",
      label: `DAH 324 controlled & restricted airspace (${dayMode})`,
      status: "pass",
      summary: `Clear of all ${airspace.activeZones} active zones (GPS & Baro)`,
    });
  }

  if (airspace.classBCompliant) {
    const peakM = Math.max(airspace.maxGpsAltitudeM, airspace.maxBaroAltitudeM ?? 0);
    const marginM = airspace.classBCeilingM - peakM;
    checks.push({
      id: "class-b-ceiling",
      label: "Class B ceiling (12,500 ft / 3,810 m ASL)",
      status: marginM < 100 ? "warn" : "pass",
      summary: `Peak ${peakM.toLocaleString("en-CA")} m ASL (${marginM} m below Class B)`,
      detail:
        airspace.maxBaroAltitudeM !== null
          ? `Max GPS ${airspace.maxGpsAltitudeM} m · Max Baro ${airspace.maxBaroAltitudeM} m`
          : `Max GPS ${airspace.maxGpsAltitudeM} m`,
    });
  } else {
    const worstExcursion = Math.max(
      airspace.maxClassBExcursionGpsM,
      airspace.maxClassBExcursionBaroM ?? 0,
    );
    checks.push({
      id: "class-b-ceiling",
      label: "Class B ceiling (12,500 ft / 3,810 m ASL)",
      status: "fail",
      summary: `Exceeded 3,810 m by +${worstExcursion} m (${airspace.secondsAboveClassB}s above ceiling)`,
      detail:
        airspace.maxBaroAltitudeM !== null
          ? `Max GPS ${airspace.maxGpsAltitudeM} m · Max Baro ${airspace.maxBaroAltitudeM} m`
          : `Max GPS ${airspace.maxGpsAltitudeM} m`,
    });
  }

  checks.push({
    id: "us-border",
    label: "Canadian domestic boundary (49th parallel / US border)",
    status: airspace.usBorderCrossed ? "fail" : "pass",
    summary: airspace.usBorderCrossed
      ? `Crossed ${airspace.usBorderLabel ?? "US border"} at T+${airspace.usBorderFirstCrossingSec}s${airspace.landingInUs ? " (landed in US)" : ""}`
      : "Entire flight stayed inside Canada",
  });

  if (airspace.takeoffInPark || airspace.landingInPark) {
    checks.push({
      id: "national-parks",
      label: "National Park boundaries",
      status: "fail",
      summary: [
        airspace.takeoffInPark ? `Launch inside ${airspace.takeoffInPark}` : null,
        airspace.landingInPark ? `Landing inside ${airspace.landingInPark}` : null,
      ]
        .filter(Boolean)
        .join(" · "),
      detail: "Parks Canada prohibits unauthorized PG launch/landing inside National Parks.",
    });
  } else if (airspace.parksOverflown.length > 0) {
    checks.push({
      id: "national-parks",
      label: "National Park boundaries",
      status: "warn",
      summary: `Overflew ${airspace.parksOverflown.join(", ")} (launched & landed outside)`,
    });
  } else {
    checks.push({
      id: "national-parks",
      label: "National Park boundaries",
      status: "pass",
      summary: "No National Park overflights or landings",
    });
  }

  if (closure.applicable && closure.gapM !== null) {
    checks.push({
      id: "fai-closure",
      label: "Closed-circuit closure (≤ 400 m HPAC/FAI)",
      status: closure.closed ? "pass" : "fail",
      summary: closure.closed
        ? `Closed within ${closure.gapM} m (≤ ${closure.limitM} m FAI Section 7D)`
        : `Closing gap ${closure.gapM} m exceeds ${closure.limitM} m HPAC/FAI limit`,
      detail: closure.closed
        ? `${closure.routeType ?? "Closed course"} qualifies for HPAC/FAI closed-circuit ratification.`
        : "XContest allows a 5–20% gap, but FAI Section 7D requires closing within the 400 m start/finish cylinder.",
    });
  } else {
    checks.push({
      id: "fai-closure",
      label: "Closed-circuit closure (≤ 400 m HPAC/FAI)",
      status: "info",
      summary: "Open distance route — closed-circuit check not applicable",
    });
  }

  checks.push({
    id: "civil-twilight",
    label: "Civil twilight landing deadline (solar elevation ≥ −6°)",
    status: !civilTwilight.compliant
      ? "fail"
      : !civilTwilight.polarTwilight && civilTwilight.marginMin < CIVIL_TWILIGHT_WARN_MARGIN_MIN
        ? "warn"
        : "pass",
    summary: civilTwilight.polarTwilight
      ? `Continuous polar civil twilight (sun ${civilTwilight.solarElevationDeg.toFixed(1)}° at landing)`
      : civilTwilight.compliant
        ? `Landed ${civilTwilight.marginMin.toFixed(1)} min before civil dusk (sun ${civilTwilight.solarElevationDeg.toFixed(1)}°)`
        : `Landed ${Math.abs(civilTwilight.marginMin).toFixed(1)} min after civil dusk (sun ${civilTwilight.solarElevationDeg.toFixed(1)}°)`,
  });

  const gRecordPresent = opts.hasGRecord ?? null;
  const gRecordLineCount = opts.gRecordLineCount ?? null;
  if (gRecordPresent !== null) {
    checks.push({
      id: "g-record",
      label: "IGC security G-record",
      status: gRecordPresent ? "pass" : "warn",
      summary: gRecordPresent
        ? `G-record present${gRecordLineCount !== null ? ` (${gRecordLineCount} lines)` : ""}`
        : "No G-record found — CIVL-approved IGC signature required for HPAC/FAI record claims",
    });
  }

  let overallStatus: ComplianceCheckStatus = "pass";
  if (checks.some((check) => check.status === "fail")) overallStatus = "fail";
  else if (checks.some((check) => check.status === "warn")) overallStatus = "warn";

  return {
    overallStatus,
    dayMode,
    flightDate,
    launchMethod,
    towRelease,
    airspace,
    closure,
    civilTwilight,
    gRecord: {
      present: gRecordPresent,
      lineCount: gRecordLineCount,
    },
    checks,
  };
}
