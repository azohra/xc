import { pointInRing } from "@azohra/xc.core";

// Piecewise US Great Lakes / St. Lawrence boundary polygon in [lng, lat] order.
const US_GREAT_LAKES_RING: readonly [number, number][] = [
  [-95.15, 49.0],
  [-94.7, 48.85],
  [-93.4, 48.6],
  [-91.5, 48.1],
  [-89.5, 48.0],
  [-88.35, 48.3],
  [-84.85, 46.85],
  [-84.35, 46.5],
  [-83.5, 45.95],
  [-82.45, 45.3],
  [-82.4, 44.2],
  [-82.42, 43.0],
  [-82.5, 42.6],
  [-82.93, 42.36],
  [-83.04, 42.33],
  [-83.08, 42.31],
  [-83.12, 42.2],
  [-83.12, 41.96],
  [-82.68, 41.68],
  [-80.5, 42.35],
  [-78.9, 42.88],
  [-79.07, 43.27],
  [-78.0, 43.65],
  [-76.5, 44.13],
  [-75.5, 44.7],
  [-74.73, 45.0],
  [-71.5, 45.0],
  [-71.08, 45.3],
  [-70.0, 46.4],
  [-69.22, 47.46],
  [-67.79, 47.18],
  [-67.27, 45.18],
  [-67.27, 38.0],
  [-95.15, 38.0],
  [-95.15, 49.0],
];

// Piecewise Alaska Panhandle US boundary polygon in [lng, lat] order.
const US_ALASKA_PANHANDLE_RING: readonly [number, number][] = [
  [-141.0, 60.3],
  [-139.0, 60.0],
  [-136.5, 59.62],
  [-135.14, 59.62],
  [-134.2, 59.0],
  [-132.4, 57.8],
  [-131.5, 56.5],
  [-130.0, 55.9],
  [-130.6, 54.72],
  [-141.0, 54.5],
  [-141.0, 60.3],
];

/** Returns a border label if (latitude, longitude) lies in US territory south/west of Canada. */
export function checkUsBorder(latitude: number, longitude: number): string | null {
  if (longitude < -141.0) return "US border (Alaska 141°W)";
  if (
    longitude >= -141.0 &&
    longitude <= -129.5 &&
    latitude >= 54.5 &&
    latitude <= 60.5 &&
    pointInRing(longitude, latitude, US_ALASKA_PANHANDLE_RING)
  ) {
    return "US border (Alaska Panhandle)";
  }
  if (longitude >= -123.35 && longitude <= -95.15 && latitude < 49.0) {
    return "US border (49th parallel)";
  }
  if (longitude < -123.35 && latitude < 48.3) {
    return "US border (Juan de Fuca / WA)";
  }
  if (
    longitude > -95.15 &&
    longitude <= -67.2 &&
    latitude < 49.1 &&
    pointInRing(longitude, latitude, US_GREAT_LAKES_RING)
  ) {
    return longitude < -75.0
      ? "US border (Great Lakes / ON–US)"
      : "US border (St. Lawrence / 45°N)";
  }
  return null;
}

/** True when (latitude, longitude) lies within domestic Canadian airspace bounds. */
export function isInsideDomesticCanada(latitude: number, longitude: number): boolean {
  return checkUsBorder(latitude, longitude) === null;
}
