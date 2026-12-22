import { degreesToRadians, normalizeDegrees, radiansToDegrees } from "@azohra/meteo.core";
import type { FlightBounds } from "./types.js";

export const EARTH_RADIUS_KM = 6371.0088;
export const KM_PER_NAUTICAL_MILE = 1.852;
export const METERS_PER_FOOT = 0.3048;
export const FEET_PER_METER = 1 / METERS_PER_FOOT;

// Mean spherical kilometres and metres per degree of latitude.
export const KM_PER_DEGREE_LATITUDE = (EARTH_RADIUS_KM * Math.PI) / 180;
export const METERS_PER_DEGREE_LATITUDE = KM_PER_DEGREE_LATITUDE * 1000;

/** Local metres per degree of longitude at a given WGS84 latitude. */
export function metersPerDegreeLongitude(latitude: number): number {
  return METERS_PER_DEGREE_LATITUDE * Math.cos(degreesToRadians(latitude));
}

export function haversineDistanceKm(
  first: { latitude: number; longitude: number },
  second: { latitude: number; longitude: number },
): number {
  const latitudeDelta = degreesToRadians(second.latitude - first.latitude);
  const longitudeDelta = degreesToRadians(second.longitude - first.longitude);
  const firstLatitude = degreesToRadians(first.latitude);
  const secondLatitude = degreesToRadians(second.latitude);
  const haversine =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(firstLatitude) * Math.cos(secondLatitude) * Math.sin(longitudeDelta / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(haversine)));
}

export function haversineDistanceM(
  first: { latitude: number; longitude: number },
  second: { latitude: number; longitude: number },
): number {
  return haversineDistanceKm(first, second) * 1000;
}

/** Exact spherical haversine great-circle distance in kilometres from scalar coordinates. */
export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  return haversineDistanceKm(
    { latitude: lat1, longitude: lon1 },
    { latitude: lat2, longitude: lon2 },
  );
}

/** Fast equirectangular distance in kilometres (< 0.2% error under 100 km). */
export function fastDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const midLatRad = degreesToRadians((lat1 + lat2) * 0.5);
  const dx = (lon2 - lon1) * Math.cos(midLatRad) * 111.3195;
  const dy = (lat2 - lat1) * 111.1329;
  return Math.hypot(dx, dy);
}

/** One spelling for a hazard's distance: tenths under 10 km, whole above.
 *  The non-breaking space keeps number and unit on one line. */
export function formatDistanceKm(value: number): string {
  return `${value < 10 ? value.toFixed(1) : Math.round(value)}\u00A0km`;
}

// Initial great-circle bearing from one point toward another, in [0, 360).
export function bearingDegrees(
  from: { latitude: number; longitude: number },
  to: { latitude: number; longitude: number },
): number {
  const fromLatitude = degreesToRadians(from.latitude);
  const toLatitude = degreesToRadians(to.latitude);
  const longitudeDelta = degreesToRadians(to.longitude - from.longitude);
  const y = Math.sin(longitudeDelta) * Math.cos(toLatitude);
  const x =
    Math.cos(fromLatitude) * Math.sin(toLatitude) -
    Math.sin(fromLatitude) * Math.cos(toLatitude) * Math.cos(longitudeDelta);
  return normalizeDegrees(radiansToDegrees(Math.atan2(y, x)));
}

/** Alias of `bearingDegrees` for concise callers. */
export const bearingDeg = bearingDegrees;

/** Initial great-circle bearing in [0, 360) from scalar coordinates. */
export function initialBearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  return bearingDegrees({ latitude: lat1, longitude: lon1 }, { latitude: lat2, longitude: lon2 });
}

// Signed shortest rotation from one bearing to another, in (-180, 180].
export function shortestArcDelta(fromDeg: number, toDeg: number): number {
  return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
}

/** Bidirectional alignment angle in [0, 90] between two bearings (e.g. tow road and wind). */
export function bidirectionalAlignmentDeg(bearingA: number, bearingB: number): number {
  const diff = Math.abs(shortestArcDelta(bearingB, bearingA));
  return Math.min(diff, Math.abs(180 - diff));
}

/** Local flat-earth offset from [lng, lat] along bearingDeg by distance in metres.
 *  Accurate well below GPS noise for camera offsets, turnpoint cylinders, and thermal rings. */
export function destinationPoint(
  lngLat: readonly [number, number],
  bearingDegValue: number,
  meters: number,
): [number, number] {
  const bearingRad = degreesToRadians(bearingDegValue);
  const km = meters / 1000;
  return [
    lngLat[0] +
      (km * Math.sin(bearingRad)) /
        (KM_PER_DEGREE_LATITUDE * Math.cos(degreesToRadians(lngLat[1]))),
    lngLat[1] + (km * Math.cos(bearingRad)) / KM_PER_DEGREE_LATITUDE,
  ];
}

/** Spherical great-circle destination [lng, lat] along initial bearingDeg by distanceKm. */
export function geodesicDestinationPoint(
  lngLat: readonly [number, number],
  bearingDegValue: number,
  distanceKm: number,
): [number, number] {
  if (distanceKm === 0) return [lngLat[0], lngLat[1]];
  const phi1 = degreesToRadians(lngLat[1]);
  const lam1 = degreesToRadians(lngLat[0]);
  const theta = degreesToRadians(bearingDegValue);
  const delta = distanceKm / EARTH_RADIUS_KM;

  const sinPhi2 =
    Math.sin(phi1) * Math.cos(delta) + Math.cos(phi1) * Math.sin(delta) * Math.cos(theta);
  const phi2 = Math.asin(Math.max(-1, Math.min(1, sinPhi2)));
  const y = Math.sin(theta) * Math.sin(delta) * Math.cos(phi1);
  const x = Math.cos(delta) - Math.sin(phi1) * Math.sin(phi2);
  const lam2 = lam1 + Math.atan2(y, x);
  const lng2 = ((((radiansToDegrees(lam2) + 540) % 360) + 360) % 360) - 180;
  return [lng2, radiansToDegrees(phi2)];
}

/** Ray-casting point-in-ring test for GeoJSON [lng, lat] rings. */
export function pointInRing(
  longitude: number,
  latitude: number,
  ring: readonly (readonly number[])[],
): boolean {
  if (ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersects =
      yi > latitude !== yj > latitude && longitude < ((xj - xi) * (latitude - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** Point-in-polygon test supporting GeoJSON Polygon rings (exterior + holes). */
export function pointInPolygon(
  longitude: number,
  latitude: number,
  rings: readonly (readonly (readonly number[])[])[],
): boolean {
  if (rings.length === 0 || !pointInRing(longitude, latitude, rings[0])) return false;
  for (let hole = 1; hole < rings.length; hole += 1) {
    if (pointInRing(longitude, latitude, rings[hole])) return false;
  }
  return true;
}

/** Bounding box [west, south, east, north] for a single [lng, lat] ring. */
export function ringBounds(ring: readonly (readonly number[])[]): FlightBounds {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const point of ring) {
    const lng = point[0];
    const lat = point[1];
    if (lng < west) west = lng;
    if (lng > east) east = lng;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  }
  return [west, south, east, north];
}

function orient2d(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function onSegment(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  px: number,
  py: number,
): boolean {
  return (
    px >= Math.min(ax, bx) - 1e-12 &&
    px <= Math.max(ax, bx) + 1e-12 &&
    py >= Math.min(ay, by) - 1e-12 &&
    py <= Math.max(ay, by) + 1e-12
  );
}

function segmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const o1 = orient2d(ax, ay, bx, by, cx, cy);
  const o2 = orient2d(ax, ay, bx, by, dx, dy);
  const o3 = orient2d(cx, cy, dx, dy, ax, ay);
  const o4 = orient2d(cx, cy, dx, dy, bx, by);
  if ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) {
    if ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0)) {
      return true;
    }
  }
  if (Math.abs(o1) <= 1e-12 && onSegment(ax, ay, bx, by, cx, cy)) return true;
  if (Math.abs(o2) <= 1e-12 && onSegment(ax, ay, bx, by, dx, dy)) return true;
  if (Math.abs(o3) <= 1e-12 && onSegment(cx, cy, dx, dy, ax, ay)) return true;
  if (Math.abs(o4) <= 1e-12 && onSegment(cx, cy, dx, dy, bx, by)) return true;
  return false;
}

/** True when segment (lon1, lat1)-(lon2, lat2) lies inside or crosses a [lng, lat] ring. */
export function segmentIntersectsRing(
  lon1: number,
  lat1: number,
  lon2: number,
  lat2: number,
  ring: readonly (readonly number[])[],
  bbox?: readonly [number, number, number, number],
): boolean {
  if (bbox) {
    const sMinLon = Math.min(lon1, lon2);
    const sMaxLon = Math.max(lon1, lon2);
    const sMinLat = Math.min(lat1, lat2);
    const sMaxLat = Math.max(lat1, lat2);
    if (sMaxLon < bbox[0] || sMinLon > bbox[2] || sMaxLat < bbox[1] || sMinLat > bbox[3]) {
      return false;
    }
  }
  if (pointInRing(lon1, lat1, ring) || pointInRing(lon2, lat2, ring)) {
    return true;
  }
  for (let i = 0; i < ring.length - 1; i += 1) {
    const a = ring[i];
    const b = ring[i + 1];
    if (segmentsIntersect(lon1, lat1, lon2, lat2, a[0], a[1], b[0], b[1])) {
      return true;
    }
  }
  return false;
}

/** Computes [west, south, east, north] bounds over GeoJSON Polygon or MultiPolygon coordinates. */
export function geometryBounds(
  geometry:
    | { type: "Polygon"; coordinates: readonly (readonly (readonly number[])[])[] }
    | {
        type: "MultiPolygon";
        coordinates: readonly (readonly (readonly (readonly number[])[])[])[];
      },
): FlightBounds {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  const visitRing = (ring: readonly (readonly number[])[]) => {
    for (const point of ring) {
      const lng = point[0];
      const lat = point[1];
      if (lng < west) west = lng;
      if (lng > east) east = lng;
      if (lat < south) south = lat;
      if (lat > north) north = lat;
    }
  };
  if (geometry.type === "Polygon") {
    for (const ring of geometry.coordinates) visitRing(ring);
  } else {
    for (const polygon of geometry.coordinates) {
      for (const ring of polygon) visitRing(ring);
    }
  }
  return [west, south, east, north];
}

export function boundsIntersect(first: FlightBounds, second: FlightBounds): boolean {
  return (
    first[0] <= second[2] && first[2] >= second[0] && first[1] <= second[3] && first[3] >= second[1]
  );
}

export function expandBounds(bounds: FlightBounds, padDeg: number): FlightBounds {
  return [bounds[0] - padDeg, bounds[1] - padDeg, bounds[2] + padDeg, bounds[3] + padDeg];
}
