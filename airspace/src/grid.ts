import {
  METERS_PER_FOOT,
  pointInRing,
  ringBounds,
  segmentIntersectsRing,
  type FlightBounds,
  type LatLon,
} from "@azohra/xc.core";
import { isInsideDomesticCanada } from "./border.js";
import type {
  AirspaceCategory,
  AirspaceClearanceResult,
  AirspaceIndex,
  AirspacePointCeiling,
  AirspaceRules,
  AirspaceZoneCollection,
  RawAirspaceCollection,
  RawAirspaceFeature,
} from "./types.js";

export { isInsideDomesticCanada };
export const isInsideCanada = isInsideDomesticCanada;

export const DEFAULT_MAX_LEGAL_ALTITUDE_M = 3_810; // 12,500 ft ASL (Canadian Class B floor)
const MIN_HEADROOM_UNDER_SHELF_M = 600;
const SHELF_BUFFER_M = 30;
const OVERFLY_BUFFER_M = 150;
const DEFAULT_UNLIMITED_CEILING_M = 18_288;

const HARD_CATEGORIES = new Set<AirspaceCategory>([
  "cyr",
  "cyd",
  "class_a_b",
  "class_c",
  "class_d",
  "transponder_e",
]);

type IndexedPolygon = {
  outer: readonly (readonly number[])[];
  holes: readonly (readonly (readonly number[])[])[];
  bbox: FlightBounds;
};

type IndexedZone = {
  id: number;
  name: string;
  category: AirspaceCategory;
  floorM: number;
  ceilingM: number;
  weekdayOnly: boolean;
  notamOnly: boolean;
  transponderRequired: boolean;
  cyaActivities: readonly string[];
  accessStatus: string | null;
  polygons: IndexedPolygon[];
  bbox: FlightBounds;
};

function normalizeCategory(raw: unknown, isPark: boolean): AirspaceCategory {
  if (isPark) return "national_park";
  switch (raw) {
    case "cyr":
    case "cyd":
    case "class_a_b":
    case "class_c":
    case "class_d":
    case "class_e":
    case "transponder_e":
    case "cya_hazard":
    case "cya_soaring":
    case "national_park":
      return raw;
    default:
      return "cya_soaring";
  }
}

function isWeekdayOnlySchedule(
  weekdayOnlyProp: unknown,
  schedule: unknown,
  timeOfDesignation: unknown,
): boolean {
  if (typeof weekdayOnlyProp === "boolean") return weekdayOnlyProp;
  if (schedule !== "weekday") return false;
  const tod = typeof timeOfDesignation === "string" ? timeOfDesignation.toUpperCase() : "";
  return !(tod.includes("SAT") && tod.includes("SUN"));
}

function isBlockingCyaHazard(zone: IndexedZone): boolean {
  if (zone.category !== "cya_hazard") return false;
  if (zone.cyaActivities.includes("H") || zone.cyaActivities.includes("S")) {
    return false;
  }
  return (
    zone.cyaActivities.length === 0 ||
    zone.cyaActivities.includes("M") ||
    zone.cyaActivities.includes("P")
  );
}

function extractPolygons(feature: RawAirspaceFeature): IndexedPolygon[] {
  const geom = feature.geometry;
  if (!geom) return [];
  const out: IndexedPolygon[] = [];
  if (geom.type === "Polygon") {
    const outer = geom.coordinates[0];
    if (outer && outer.length >= 4) {
      out.push({
        outer,
        holes: geom.coordinates.slice(1).filter((h) => h.length >= 4),
        bbox: ringBounds(outer),
      });
    }
  } else if (geom.type === "MultiPolygon") {
    for (const poly of geom.coordinates) {
      const outer = poly[0];
      if (outer && outer.length >= 4) {
        out.push({
          outer,
          holes: poly.slice(1).filter((h) => h.length >= 4),
          bbox: ringBounds(outer),
        });
      }
    }
  }
  return out;
}

function zoneContainsPoint(zone: IndexedZone, lon: number, lat: number): boolean {
  const b = zone.bbox;
  if (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) return false;
  for (let i = 0; i < zone.polygons.length; i += 1) {
    const p = zone.polygons[i];
    const pb = p.bbox;
    if (lon < pb[0] || lon > pb[2] || lat < pb[1] || lat > pb[3]) continue;
    if (!pointInRing(lon, lat, p.outer)) continue;
    let inHole = false;
    for (let h = 0; h < p.holes.length; h += 1) {
      if (pointInRing(lon, lat, p.holes[h])) {
        inHole = true;
        break;
      }
    }
    if (!inHole) return true;
  }
  return false;
}

function zoneIntersectsSegment(
  zone: IndexedZone,
  lon1: number,
  lat1: number,
  lon2: number,
  lat2: number,
): boolean {
  const b = zone.bbox;
  const sMinLon = Math.min(lon1, lon2);
  const sMaxLon = Math.max(lon1, lon2);
  const sMinLat = Math.min(lat1, lat2);
  const sMaxLat = Math.max(lat1, lat2);
  if (sMaxLon < b[0] || sMinLon > b[2] || sMaxLat < b[1] || sMinLat > b[3]) {
    return false;
  }
  for (let i = 0; i < zone.polygons.length; i += 1) {
    const p = zone.polygons[i];
    if (segmentIntersectsRing(lon1, lat1, lon2, lat2, p.outer, p.bbox)) {
      if (p.holes.length > 0) {
        let fullyInHole = false;
        for (let h = 0; h < p.holes.length; h += 1) {
          const hole = p.holes[h];
          if (
            pointInRing(lon1, lat1, hole) &&
            pointInRing(lon2, lat2, hole) &&
            !segmentIntersectsRing(lon1, lat1, lon2, lat2, hole)
          ) {
            fullyInHole = true;
            break;
          }
        }
        if (fullyInHole) continue;
      }
      return true;
    }
  }
  return false;
}

type ResolvedRules = Required<AirspaceRules>;

function resolveRules(rules?: AirspaceRules): ResolvedRules {
  return {
    dayMode: rules?.dayMode ?? "weekday",
    stayInCanada: rules?.stayInCanada ?? true,
    avoidTransponderE: rules?.avoidTransponderE ?? true,
    maxLegalAltitudeM: rules?.maxLegalAltitudeM ?? DEFAULT_MAX_LEGAL_ALTITUDE_M,
    avoidNationalParks: rules?.avoidNationalParks ?? false,
    avoidCyaHazard: rules?.avoidCyaHazard ?? true,
    allowOverflyLowZones: rules?.allowOverflyLowZones ?? true,
  };
}

class SpatialAirspaceIndex implements AirspaceIndex {
  readonly zoneCount: number;
  private readonly zones: readonly IndexedZone[];
  private readonly cellDeg = 0.5;
  private readonly grid = new Map<number, IndexedZone[]>();

  constructor(
    airspaceCollection?: AirspaceZoneCollection | RawAirspaceCollection | null,
    parksCollection?: AirspaceZoneCollection | RawAirspaceCollection | null,
  ) {
    const zones: IndexedZone[] = [];
    let nextId = 1;

    const ingest = (
      col: AirspaceZoneCollection | RawAirspaceCollection | null | undefined,
      isPark: boolean,
    ) => {
      if (!col?.features) return;
      for (const feat of col.features) {
        const polygons = extractPolygons(feat);
        if (polygons.length === 0) continue;
        const props = (feat.properties ?? {}) as Record<string, unknown>;
        const category = normalizeCategory(props.category, isPark);
        const floorM =
          typeof props.floorM === "number"
            ? props.floorM
            : typeof props.floor_m === "number"
              ? props.floor_m
              : typeof props.floor_ft === "number"
                ? props.floor_ft * METERS_PER_FOOT
                : 0;
        const rawCeilingM =
          typeof props.ceilingM === "number"
            ? props.ceilingM
            : typeof props.ceiling_m === "number"
              ? props.ceiling_m
              : typeof props.ceiling_ft === "number"
                ? props.ceiling_ft * METERS_PER_FOOT
                : DEFAULT_UNLIMITED_CEILING_M;
        const ceilingM = isPark && rawCeilingM <= 0 ? DEFAULT_UNLIMITED_CEILING_M : rawCeilingM;

        let minLon = Infinity;
        let minLat = Infinity;
        let maxLon = -Infinity;
        let maxLat = -Infinity;
        for (const p of polygons) {
          if (p.bbox[0] < minLon) minLon = p.bbox[0];
          if (p.bbox[1] < minLat) minLat = p.bbox[1];
          if (p.bbox[2] > maxLon) maxLon = p.bbox[2];
          if (p.bbox[3] > maxLat) maxLat = p.bbox[3];
        }

        const cyaActsRaw = Array.isArray(props.cyaActivities)
          ? props.cyaActivities
          : Array.isArray(props.cya_activities)
            ? props.cya_activities
            : [];

        const zone: IndexedZone = {
          id: nextId++,
          name:
            typeof props.name === "string"
              ? props.name
              : typeof props.adminAreaNameEng === "string"
                ? props.adminAreaNameEng
                : `${category.toUpperCase()} #${nextId}`,
          category,
          floorM,
          ceilingM,
          weekdayOnly: isWeekdayOnlySchedule(
            props.weekdayOnly ?? props.weekday_only,
            props.schedule,
            props.timeOfDesignation ?? props.time_of_designation,
          ),
          notamOnly:
            typeof props.notamOnly === "boolean" ? props.notamOnly : props.schedule === "notam",
          transponderRequired:
            typeof props.transponderRequired === "boolean"
              ? props.transponderRequired
              : typeof props.transponder_required === "boolean"
                ? props.transponder_required
                : category === "transponder_e",
          cyaActivities: cyaActsRaw.map(String),
          accessStatus:
            typeof props.accessStatus === "string"
              ? props.accessStatus
              : typeof props.access_status === "string"
                ? props.access_status
                : null,
          polygons,
          bbox: [minLon, minLat, maxLon, maxLat],
        };
        zones.push(zone);
        this.insertIntoGrid(zone);
      }
    };

    ingest(airspaceCollection, false);
    ingest(parksCollection, true);

    // Sort buckets lowest-floor first for deterministic limiter reporting.
    for (const bucket of this.grid.values()) {
      bucket.sort((a, b) => a.floorM - b.floorM || a.id - b.id);
    }

    this.zones = zones;
    this.zoneCount = zones.length;
  }

  private cellKey(iy: number, ix: number): number {
    return (iy + 10_000) * 65_536 + (ix + 10_000);
  }

  private insertIntoGrid(zone: IndexedZone): void {
    const deg = this.cellDeg;
    const x0 = Math.floor(zone.bbox[0] / deg);
    const y0 = Math.floor(zone.bbox[1] / deg);
    const x1 = Math.floor(zone.bbox[2] / deg);
    const y1 = Math.floor(zone.bbox[3] / deg);
    for (let iy = y0; iy <= y1; iy += 1) {
      for (let ix = x0; ix <= x1; ix += 1) {
        const key = this.cellKey(iy, ix);
        let bucket = this.grid.get(key);
        if (!bucket) {
          bucket = [];
          this.grid.set(key, bucket);
        }
        bucket.push(zone);
      }
    }
  }

  private isZoneActive(zone: IndexedZone, rules: ResolvedRules): boolean {
    if (zone.notamOnly) return false;
    if (zone.weekdayOnly && rules.dayMode === "weekend") return false;
    if (zone.category === "national_park") {
      return rules.avoidNationalParks;
    }
    if (zone.category === "transponder_e") {
      return rules.avoidTransponderE;
    }
    if (zone.category === "cya_soaring") return false;
    if (zone.category === "cya_hazard") {
      return rules.avoidCyaHazard && isBlockingCyaHazard(zone);
    }
    return HARD_CATEGORIES.has(zone.category);
  }

  private candidatesAtPoint(lat: number, lon: number): readonly IndexedZone[] {
    const key = this.cellKey(Math.floor(lat / this.cellDeg), Math.floor(lon / this.cellDeg));
    return this.grid.get(key) ?? [];
  }

  private candidatesForSegment(from: LatLon, to: LatLon): IndexedZone[] {
    const deg = this.cellDeg;
    const x0 = Math.floor(Math.min(from.lon, to.lon) / deg);
    const x1 = Math.floor(Math.max(from.lon, to.lon) / deg);
    const y0 = Math.floor(Math.min(from.lat, to.lat) / deg);
    const y1 = Math.floor(Math.max(from.lat, to.lat) / deg);

    if (x0 === x1 && y0 === y1) {
      return this.grid.get(this.cellKey(y0, x0)) ?? [];
    }

    const seen = new Set<number>();
    const out: IndexedZone[] = [];
    for (let iy = y0; iy <= y1; iy += 1) {
      for (let ix = x0; ix <= x1; ix += 1) {
        const bucket = this.grid.get(this.cellKey(iy, ix));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i += 1) {
          const z = bucket[i];
          if (!seen.has(z.id)) {
            seen.add(z.id);
            out.push(z);
          }
        }
      }
    }
    return out;
  }

  pointCeilingM(lat: number, lon: number, rulesInput?: AirspaceRules): AirspacePointCeiling {
    const rules = resolveRules(rulesInput);
    if (rules.stayInCanada && !isInsideDomesticCanada(lat, lon)) {
      return {
        ceilingM: 0,
        blockedFromSurface: true,
        limiterName: "US Border (49th parallel)",
        limiterCategory: null,
        inNationalPark: null,
        outsideCanada: true,
      };
    }

    let ceilingM = rules.maxLegalAltitudeM;
    let blockedFromSurface = false;
    let limiterName: string | null = null;
    let limiterCategory: AirspaceCategory | null = null;
    let inNationalPark: string | null = null;

    const candidates = this.candidatesAtPoint(lat, lon);
    for (let i = 0; i < candidates.length; i += 1) {
      const z = candidates[i];
      if (z.category === "national_park") {
        if (zoneContainsPoint(z, lon, lat)) {
          inNationalPark = z.name;
          if (rules.avoidNationalParks) {
            ceilingM = 0;
            blockedFromSurface = true;
            limiterName = z.name;
            limiterCategory = "national_park";
          }
        }
        continue;
      }

      if (!this.isZoneActive(z, rules)) continue;
      if (z.floorM >= ceilingM) continue;
      if (!zoneContainsPoint(z, lon, lat)) continue;

      if (z.floorM <= 150) {
        blockedFromSurface = true;
        ceilingM = 0;
        limiterName = z.name;
        limiterCategory = z.category;
        break;
      } else if (z.floorM < ceilingM) {
        ceilingM = z.floorM;
        limiterName = z.name;
        limiterCategory = z.category;
      }
    }

    return {
      ceilingM,
      blockedFromSurface,
      limiterName,
      limiterCategory,
      inNationalPark,
      outsideCanada: false,
    };
  }

  isPointClear(
    lat: number,
    lon: number,
    altM: number,
    rulesInput?: AirspaceRules,
  ): AirspaceClearanceResult {
    const rules = resolveRules(rulesInput);
    if (rules.stayInCanada && !isInsideDomesticCanada(lat, lon)) {
      return {
        clear: false,
        blocker: "US Border",
        blockerCategory: null,
        maxAllowedAltM: 0,
        outsideCanada: true,
      };
    }

    if (altM > rules.maxLegalAltitudeM + 1) {
      return {
        clear: false,
        blocker: `Class B ceiling (${rules.maxLegalAltitudeM} m)`,
        blockerCategory: "class_a_b",
        maxAllowedAltM: rules.maxLegalAltitudeM,
        outsideCanada: false,
      };
    }

    let maxAllowedAltM = rules.maxLegalAltitudeM;
    const candidates = this.candidatesAtPoint(lat, lon);
    for (let i = 0; i < candidates.length; i += 1) {
      const z = candidates[i];
      if (!this.isZoneActive(z, rules)) continue;
      if (!zoneContainsPoint(z, lon, lat)) continue;
      if (z.floorM < maxAllowedAltM && z.floorM > 0) {
        maxAllowedAltM = z.floorM;
      }
      if (altM >= z.floorM - 1 && altM <= z.ceilingM + 1) {
        return {
          clear: false,
          blocker: z.name,
          blockerCategory: z.category,
          maxAllowedAltM: z.floorM <= 150 ? 0 : z.floorM,
          outsideCanada: false,
        };
      }
    }

    return {
      clear: true,
      blocker: null,
      blockerCategory: null,
      maxAllowedAltM,
      outsideCanada: false,
    };
  }

  pointBlocked(lat: number, lon: number, altM: number, rulesInput?: AirspaceRules): boolean {
    return !this.isPointClear(lat, lon, altM, rulesInput).clear;
  }

  segmentClearance(
    from: LatLon,
    to: LatLon,
    altM: number,
    rulesInput?: AirspaceRules,
  ): AirspaceClearanceResult {
    const rules = resolveRules(rulesInput);
    if (
      rules.stayInCanada &&
      (!isInsideDomesticCanada(from.lat, from.lon) || !isInsideDomesticCanada(to.lat, to.lon))
    ) {
      return {
        clear: false,
        blocker: "US Border",
        blockerCategory: null,
        maxAllowedAltM: 0,
        outsideCanada: true,
      };
    }

    if (altM > rules.maxLegalAltitudeM + 1) {
      return {
        clear: false,
        blocker: `Class B ceiling (${rules.maxLegalAltitudeM} m)`,
        blockerCategory: "class_a_b",
        maxAllowedAltM: rules.maxLegalAltitudeM,
        outsideCanada: false,
      };
    }

    let maxAllowedAltM = rules.maxLegalAltitudeM;
    const candidates = this.candidatesForSegment(from, to);
    for (let i = 0; i < candidates.length; i += 1) {
      const z = candidates[i];
      if (!this.isZoneActive(z, rules)) continue;
      if (altM < z.floorM - 1 || altM > z.ceilingM + 1) {
        if (
          z.floorM > altM &&
          z.floorM < maxAllowedAltM &&
          zoneIntersectsSegment(z, from.lon, from.lat, to.lon, to.lat)
        ) {
          maxAllowedAltM = z.floorM;
        }
        continue;
      }
      if (zoneIntersectsSegment(z, from.lon, from.lat, to.lon, to.lat)) {
        return {
          clear: false,
          blocker: z.name,
          blockerCategory: z.category,
          maxAllowedAltM: z.floorM <= 150 ? 0 : z.floorM,
          outsideCanada: false,
        };
      }
    }

    return {
      clear: true,
      blocker: null,
      blockerCategory: null,
      maxAllowedAltM,
      outsideCanada: false,
    };
  }

  /** Evaluates whether a flight leg can clear under a shelf or over a
   *  low-topped control zone, returning the highest clear cruise altitude or blocker. */
  segmentEffectiveCeilingM(
    from: LatLon,
    to: LatLon,
    groundElevM: number,
    blhTopAslM: number,
    rulesInput?: AirspaceRules,
  ): AirspaceClearanceResult {
    const rules = resolveRules(rulesInput);
    if (
      rules.stayInCanada &&
      (!isInsideDomesticCanada(from.lat, from.lon) || !isInsideDomesticCanada(to.lat, to.lon))
    ) {
      return {
        clear: false,
        blocker: "US Border",
        blockerCategory: null,
        maxAllowedAltM: 0,
        outsideCanada: true,
      };
    }

    let maxAllowedAltM = rules.maxLegalAltitudeM;
    const candidates = this.candidatesForSegment(from, to);

    for (let i = 0; i < candidates.length; i += 1) {
      const z = candidates[i];
      if (!this.isZoneActive(z, rules)) continue;
      if (z.floorM >= maxAllowedAltM) continue;
      if (!zoneIntersectsSegment(z, from.lon, from.lat, to.lon, to.lat)) continue;

      if (
        rules.allowOverflyLowZones &&
        z.ceilingM + OVERFLY_BUFFER_M < Math.min(blhTopAslM, maxAllowedAltM) &&
        z.ceilingM < groundElevM + 1300
      ) {
        continue;
      }

      const headroomM = z.floorM - groundElevM;
      if (headroomM >= MIN_HEADROOM_UNDER_SHELF_M) {
        const underShelf = z.floorM - SHELF_BUFFER_M;
        if (underShelf < maxAllowedAltM) {
          maxAllowedAltM = underShelf;
        }
        continue;
      }

      return {
        clear: false,
        blocker: z.name,
        blockerCategory: z.category,
        maxAllowedAltM: 0,
        outsideCanada: false,
      };
    }

    return {
      clear: true,
      blocker: null,
      blockerCategory: null,
      maxAllowedAltM,
      outsideCanada: false,
    };
  }

  listWeekdayZonesInBounds(bounds: FlightBounds): string[] {
    const [minLon, minLat, maxLon, maxLat] = bounds;
    const names = new Set<string>();
    for (const z of this.zones) {
      if (!z.weekdayOnly || z.notamOnly) continue;
      if (z.category === "cya_soaring" || z.category === "national_park") continue;
      if (z.category === "cya_hazard" && !isBlockingCyaHazard(z)) continue;
      if (
        z.bbox[2] >= minLon &&
        z.bbox[0] <= maxLon &&
        z.bbox[3] >= minLat &&
        z.bbox[1] <= maxLat
      ) {
        names.add(z.name);
      }
    }
    return [...names].sort();
  }
}

export function createAirspaceIndex(
  airspaceCollection?: AirspaceZoneCollection | RawAirspaceCollection | null,
  parksCollection?: AirspaceZoneCollection | RawAirspaceCollection | null,
): AirspaceIndex {
  return new SpatialAirspaceIndex(airspaceCollection, parksCollection);
}

export function createEmptyAirspaceIndex(): AirspaceIndex {
  return new SpatialAirspaceIndex(null, null);
}

/** Convenience predicate returning true when `(lat, lon, altM)` is blocked by active airspace. */
export function pointBlocked(
  index: AirspaceIndex,
  lat: number,
  lon: number,
  altM: number,
  rules?: AirspaceRules,
): boolean {
  return index.pointBlocked(lat, lon, altM, rules);
}
