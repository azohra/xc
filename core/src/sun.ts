import { degreesToRadians, normalizeDegrees, radiansToDegrees } from "@azohra/meteo.core";
import { clamp } from "./math.js";

const DAY_MS = 86_400_000;
const J1970 = 2_440_588;
const J2000 = 2_451_545;
const OBLIQUITY = degreesToRadians(23.4397);

// Solar elevation thresholds (degrees) used in NOAA solar calculations:
// -0.833 deg accounts for standard atmospheric refraction + solar disc radius.
// -6.0 deg defines civil twilight, the HPAC/FAI legal landing deadline.
export const SUNRISE_ELEVATION_DEG = -0.833;
export const CIVIL_TWILIGHT_ELEVATION_DEG = -6.0;

export type SunPosition = {
  azimuthDeg: number;
  elevationDeg: number;
};

export type SolarDay = {
  dateIso: string;
  latitude: number;
  longitude: number;
  solarNoonUtcHours: number;
  daylightHours: number;
  civilTwilightHours: number;
  sunriseUtcHours: number | null;
  sunsetUtcHours: number | null;
  civilDawnUtcHours: number | null;
  civilDuskUtcHours: number | null;
};

export type SolarDayWindow = {
  solarDateUtc: string;
  solarNoonMs: number;
  sunriseMs: number | null;
  sunsetMs: number | null;
  civilDawnMs: number | null;
  civilDuskMs: number | null;
  daylightHours: number;
  civilTwilightHours: number;
};

export type CivilTwilightMargin = {
  /** Minutes before civil dusk (positive = landed before civil dusk; negative = after). */
  marginMin: number;
  /** Solar elevation in degrees at the exact landing timestamp. */
  solarElevationDeg: number;
  /** Exact UTC timestamp of evening civil dusk (-6 deg), or null in polar twilight. */
  civilDuskMs: number | null;
  /** True when the sun stays above -6 deg all night (e.g. high-latitude summer solstice). */
  polarTwilight: boolean;
};

/** Solar compass azimuth (0 north, 90 east) and elevation above the horizon, degrees. */
export function sunPosition(at: Date, latitude: number, longitude: number): SunPosition {
  const days = at.getTime() / DAY_MS - 0.5 + J1970 - J2000;
  const meanAnomaly = degreesToRadians(357.5291 + 0.98560028 * days);
  const centre = degreesToRadians(
    1.9148 * Math.sin(meanAnomaly) +
      0.02 * Math.sin(2 * meanAnomaly) +
      0.0003 * Math.sin(3 * meanAnomaly),
  );
  const eclipticLongitude = meanAnomaly + centre + degreesToRadians(102.9372) + Math.PI;
  const declination = Math.asin(Math.sin(eclipticLongitude) * Math.sin(OBLIQUITY));
  const rightAscension = Math.atan2(
    Math.sin(eclipticLongitude) * Math.cos(OBLIQUITY),
    Math.cos(eclipticLongitude),
  );
  const siderealTime = degreesToRadians(280.16 + 360.9856235 * days) + degreesToRadians(longitude);
  const hourAngle = siderealTime - rightAscension;
  const phi = degreesToRadians(latitude);
  const elevation = Math.asin(
    clamp(
      Math.sin(phi) * Math.sin(declination) +
        Math.cos(phi) * Math.cos(declination) * Math.cos(hourAngle),
      -1,
      1,
    ),
  );
  const fromSouth = Math.atan2(
    Math.sin(hourAngle),
    Math.cos(hourAngle) * Math.sin(phi) - Math.tan(declination) * Math.cos(phi),
  );
  return {
    azimuthDeg: normalizeDegrees(radiansToDegrees(fromSouth) + 180),
    elevationDeg: radiansToDegrees(elevation),
  };
}

function solarParametersForDay(
  year: number,
  monthIdx0: number,
  dayOfMonth: number,
  fracHourUtc = 12,
): { declRad: number; eqtimeMin: number } {
  const startOfYear = Date.UTC(year, 0, 1);
  const current = Date.UTC(year, monthIdx0, dayOfMonth);
  const doy = Math.floor((current - startOfYear) / DAY_MS) + 1;
  const daysInYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 366 : 365;
  const gamma = ((2 * Math.PI) / daysInYear) * (doy - 1 + (fracHourUtc - 12) / 24);
  const eqtimeMin =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));
  const declRad =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);
  return { declRad, eqtimeMin };
}

/** NOAA solar elevation angle (degrees) at (lat, lon) and UTC epoch timestamp timeMs. */
export function solarElevationDeg(lat: number, lon: number, timeMs: number): number {
  const d = new Date(timeMs);
  const utcHours = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
  const { declRad, eqtimeMin } = solarParametersForDay(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    utcHours,
  );
  const trueSolarMin = (((utcHours * 60 + eqtimeMin + 4 * lon) % 1440) + 1440) % 1440;
  const hourAngleDeg = trueSolarMin / 4 - 180;
  const haRad = degreesToRadians(hourAngleDeg);
  const latRad = degreesToRadians(lat);
  const sinElev = clamp(
    Math.sin(latRad) * Math.sin(declRad) + Math.cos(latRad) * Math.cos(declRad) * Math.cos(haRad),
    -1,
    1,
  );
  return radiansToDegrees(Math.asin(sinElev));
}

function windowForElevation(
  latitude: number,
  declRad: number,
  solarNoonUtcHours: number,
  elevationDeg: number,
): { durationHours: number; startUtcHours: number | null; endUtcHours: number | null } {
  const latRad = degreesToRadians(latitude);
  const zenithRad = degreesToRadians(90 - elevationDeg);
  const cosHa =
    Math.cos(zenithRad) / (Math.cos(latRad) * Math.cos(declRad)) -
    Math.tan(latRad) * Math.tan(declRad);
  if (cosHa <= -1) {
    return { durationHours: 24, startUtcHours: null, endUtcHours: null };
  }
  if (cosHa >= 1) {
    return { durationHours: 0, startUtcHours: null, endUtcHours: null };
  }
  const halfHours = radiansToDegrees(Math.acos(cosHa)) / 15;
  return {
    durationHours: 2 * halfHours,
    startUtcHours: (((solarNoonUtcHours - halfHours) % 24) + 24) % 24,
    endUtcHours: (((solarNoonUtcHours + halfHours) % 24) + 24) % 24,
  };
}

/** NOAA daylight and civil-twilight window for a location and UTC calendar date. */
export function solarDay(latitude: number, longitude: number, dateUtc: Date): SolarDay {
  const { declRad, eqtimeMin } = solarParametersForDay(
    dateUtc.getUTCFullYear(),
    dateUtc.getUTCMonth(),
    dateUtc.getUTCDate(),
    12,
  );
  const solarNoonUtcHours = (((12 - longitude / 15 - eqtimeMin / 60) % 24) + 24) % 24;
  const daylight = windowForElevation(latitude, declRad, solarNoonUtcHours, SUNRISE_ELEVATION_DEG);
  const twilight = windowForElevation(
    latitude,
    declRad,
    solarNoonUtcHours,
    CIVIL_TWILIGHT_ELEVATION_DEG,
  );
  return {
    dateIso: dateUtc.toISOString().slice(0, 10),
    latitude,
    longitude,
    solarNoonUtcHours,
    daylightHours: daylight.durationHours,
    civilTwilightHours: twilight.durationHours,
    sunriseUtcHours: daylight.startUtcHours,
    sunsetUtcHours: daylight.endUtcHours,
    civilDawnUtcHours: twilight.startUtcHours,
    civilDuskUtcHours: twilight.endUtcHours,
  };
}

/** NOAA sunrise, sunset, civil dawn, and civil dusk UTC epoch timestamps anchored
 *  to the local solar day containing refTimeMs (properly crossing 00:00Z across
 *  western longitudes so civilDuskMs is always that evening's dusk). */
export function solarDayUtc(lat: number, lon: number, refTimeMs: number): SolarDayWindow {
  const approxLocalMs = refTimeMs + (lon / 15) * 3_600_000;
  const localDate = new Date(approxLocalMs);
  const year = localDate.getUTCFullYear();
  const month = localDate.getUTCMonth();
  const day = localDate.getUTCDate();
  const baseMidnightUtc = Date.UTC(year, month, day, 0, 0, 0);

  const { declRad, eqtimeMin } = solarParametersForDay(year, month, day, 12);
  const solarNoonHours = 12 - lon / 15 - eqtimeMin / 60;
  const solarNoonMs = baseMidnightUtc + solarNoonHours * 3_600_000;

  const solveWindow = (
    elevDeg: number,
  ): { hours: number; startMs: number | null; endMs: number | null } => {
    const latRad = degreesToRadians(lat);
    const zenithRad = degreesToRadians(90 - elevDeg);
    const cosHa =
      Math.cos(zenithRad) / (Math.cos(latRad) * Math.cos(declRad)) -
      Math.tan(latRad) * Math.tan(declRad);
    if (cosHa <= -1) return { hours: 24, startMs: null, endMs: null };
    if (cosHa >= 1) return { hours: 0, startMs: null, endMs: null };
    const halfHours = radiansToDegrees(Math.acos(cosHa)) / 15;
    return {
      hours: 2 * halfHours,
      startMs: solarNoonMs - halfHours * 3_600_000,
      endMs: solarNoonMs + halfHours * 3_600_000,
    };
  };

  const dayWin = solveWindow(SUNRISE_ELEVATION_DEG);
  const twiWin = solveWindow(CIVIL_TWILIGHT_ELEVATION_DEG);
  const mm = String(month + 1).padStart(2, "0");
  const dd = String(day).padStart(2, "0");

  return {
    solarDateUtc: `${year}-${mm}-${dd}`,
    solarNoonMs,
    sunriseMs: dayWin.startMs,
    sunsetMs: dayWin.endMs,
    civilDawnMs: twiWin.startMs,
    civilDuskMs: twiWin.endMs,
    daylightHours: dayWin.hours,
    civilTwilightHours: twiWin.hours,
  };
}

/** Computes the landing civil-twilight margin (minutes before solar elevation drops
 *  below -6.0 deg) anchored to the landing's local solar day, avoiding UTC date-boundary
 *  wrap bugs across western longitudes (where evening dusk falls after 00:00 UTC). */
export function civilTwilightMarginMinutes(
  landingMs: number,
  latitude: number,
  longitude: number,
): CivilTwilightMargin {
  const landingElevation = sunPosition(new Date(landingMs), latitude, longitude).elevationDeg;

  const localApproxNoonHourUtc = (((12 - longitude / 15) % 24) + 24) % 24;
  const utcDayStart = Date.UTC(
    new Date(landingMs).getUTCFullYear(),
    new Date(landingMs).getUTCMonth(),
    new Date(landingMs).getUTCDate(),
  );
  const candidates = [
    utcDayStart - DAY_MS + localApproxNoonHourUtc * 3_600_000,
    utcDayStart + localApproxNoonHourUtc * 3_600_000,
    utcDayStart + DAY_MS + localApproxNoonHourUtc * 3_600_000,
  ];
  let solarNoonMs = candidates[0];
  let bestDist = Math.abs(landingMs - candidates[0]);
  for (const candidate of candidates) {
    const dist = Math.abs(landingMs - candidate);
    if (dist < bestDist) {
      bestDist = dist;
      solarNoonMs = candidate;
    }
  }

  let peakMs = solarNoonMs;
  let peakEl = -90;
  for (let offsetMin = -60; offsetMin <= 60; offsetMin += 5) {
    const t = solarNoonMs + offsetMin * 60_000;
    const el = sunPosition(new Date(t), latitude, longitude).elevationDeg;
    if (el > peakEl) {
      peakEl = el;
      peakMs = t;
    }
  }

  const stepMs = 10 * 60_000;
  let prevMs = peakMs;
  let prevEl = peakEl;
  let lowMs: number | null = null;
  let highMs: number | null = null;
  for (let offsetMs = stepMs; offsetMs <= 12.5 * 3_600_000; offsetMs += stepMs) {
    const t = peakMs + offsetMs;
    const el = sunPosition(new Date(t), latitude, longitude).elevationDeg;
    if (prevEl >= CIVIL_TWILIGHT_ELEVATION_DEG && el < CIVIL_TWILIGHT_ELEVATION_DEG) {
      lowMs = prevMs;
      highMs = t;
      break;
    }
    prevMs = t;
    prevEl = el;
  }

  if (lowMs === null || highMs === null) {
    const polarTwilight = prevEl >= CIVIL_TWILIGHT_ELEVATION_DEG;
    return {
      marginMin: polarTwilight ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY,
      solarElevationDeg: landingElevation,
      civilDuskMs: null,
      polarTwilight,
    };
  }

  let lo = lowMs;
  let hi = highMs;
  for (let iter = 0; iter < 20; iter += 1) {
    const midMs = (lo + hi) / 2;
    const midEl = sunPosition(new Date(midMs), latitude, longitude).elevationDeg;
    if (midEl >= CIVIL_TWILIGHT_ELEVATION_DEG) lo = midMs;
    else hi = midMs;
  }
  const civilDuskMs = Math.round((lo + hi) / 2);
  return {
    marginMin: (civilDuskMs - landingMs) / 60_000,
    solarElevationDeg: landingElevation,
    civilDuskMs,
    polarTwilight: false,
  };
}
