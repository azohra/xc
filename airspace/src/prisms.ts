import {
  boundsIntersect,
  expandBounds,
  FEET_PER_METER,
  geometryBounds,
  type FlightBounds,
} from "@azohra/xc.core";
import {
  airspaceCategories,
  type AirspaceCategory,
  type AirspaceCeilingSheet,
  type AirspaceDayMode,
  type AirspaceFilterOptions,
  type AirspacePrism,
  type AirspaceZoneCollection,
  type AirspaceZoneFeature,
  type AirspaceZoneProperties,
  type BuildAirspacePrismsOptions,
  type RawAirspaceCollection,
  type RawAirspaceFeature,
} from "./types.js";

// Canadian Class B floor / HAGAR VFR paragliding ceiling: 12,500 ft ASL = 3,810 m exact.
export const CLASS_B_CEILING_FT = 12_500;
export const CLASS_B_CEILING_M = 3_810;

const MIN_PRISM_THICKNESS_M = 120;
const DEFAULT_PRISM_CEILING_CAP_M = 5_500;
const PARK_BORDER_HEIGHT_M = 80;
const CEILING_LATTICE_LINES = 4;
const VALID_CATEGORIES = new Set<string>(airspaceCategories);

function inferWeekdayOnly(props: Record<string, unknown>): boolean {
  if (typeof props.weekdayOnly === "boolean") return props.weekdayOnly;
  if (typeof props.weekday_only === "boolean") return props.weekday_only;
  const schedule = typeof props.schedule === "string" ? props.schedule.toLowerCase() : "";
  const tod =
    typeof props.timeOfDesignation === "string"
      ? props.timeOfDesignation
      : typeof props.time_of_designation === "string"
        ? props.time_of_designation
        : "";
  const upper = tod.toUpperCase();
  if (schedule === "weekday") {
    return !(upper.includes("SAT") && upper.includes("SUN"));
  }
  return upper.includes("MON") && (upper.includes("FRI") || upper.includes("SAT"));
}

function inferCategory(
  props: Record<string, unknown>,
  zoneClass: string,
  name: string,
): AirspaceCategory {
  const rawCat = typeof props.category === "string" ? props.category.toLowerCase() : "";
  if (VALID_CATEGORIES.has(rawCat)) return rawCat as AirspaceCategory;
  if (
    props.distributionType === "NP" ||
    typeof props.parkId === "string" ||
    typeof props.park_id === "string" ||
    typeof props.adminAreaId === "string"
  ) {
    return "national_park";
  }
  const ac = zoneClass.toUpperCase();
  const upperName = name.toUpperCase();
  if (upperName.includes("NATIONAL PARK")) return "national_park";
  if (ac === "A" || ac === "B") return "class_a_b";
  if (ac === "C") return "class_c";
  if (ac === "D" || ac === "CTR") return "class_d";
  if (ac === "R" || ac === "P" || upperName.startsWith("CYR")) return "cyr";
  if (ac === "Q" || upperName.startsWith("CYD")) return "cyd";
  if (ac === "GP") return "cya_soaring";
  if (ac === "F" || ac === "W" || upperName.startsWith("CYA")) {
    const acts = Array.isArray(props.cyaActivities)
      ? props.cyaActivities
      : Array.isArray(props.cya_activities)
        ? props.cya_activities
        : [];
    const upperActs = acts.map((v) => String(v).toUpperCase());
    if (
      (upperActs.length > 0 && upperActs.every((a) => a === "H" || a === "S")) ||
      /\(\s*[HS](?:\s*,\s*[HS])*\s*\)/.test(upperName)
    ) {
      return "cya_soaring";
    }
    return "cya_hazard";
  }
  if (props.transponderRequired === false || props.transponder_required === false) {
    return "class_e";
  }
  return "transponder_e";
}

function numberProp(props: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = props[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}

/** Normalizes either canonical camelCase DAH 324 GeoJSON features or snake_case
 *  exported airspace/national-parks GeoJSON into a typed AirspaceZoneFeature. */
export function normalizeAirspaceFeature(
  raw: RawAirspaceFeature,
  index = 0,
): AirspaceZoneFeature | null {
  const geom = raw.geometry;
  if (!geom || (geom.type !== "Polygon" && geom.type !== "MultiPolygon")) return null;
  const props = raw.properties ?? {};
  const name =
    typeof props.name === "string"
      ? props.name
      : typeof props.adminAreaNameEng === "string"
        ? props.adminAreaNameEng
        : `Airspace ${index + 1}`;
  const isPark =
    props.category === "national_park" ||
    props.distributionType === "NP" ||
    typeof props.parkId === "string" ||
    typeof props.park_id === "string" ||
    typeof props.adminAreaId === "string" ||
    name.toUpperCase().includes("NATIONAL PARK");

  const zoneClass =
    typeof props.zoneClass === "string"
      ? props.zoneClass
      : typeof props.airspace_class === "string"
        ? props.airspace_class
        : isPark
          ? "P"
          : "E";

  const category = inferCategory(props, zoneClass, name);
  const floorFt = numberProp(props, "floorFt", "floor_ft");
  const ceilingFt = numberProp(props, "ceilingFt", "ceiling_ft");
  const floorM =
    numberProp(props, "floorM", "floor_m") ??
    (floorFt !== undefined ? floorFt / FEET_PER_METER : 0);
  const ceilingM =
    numberProp(props, "ceilingM", "ceiling_m") ??
    (ceilingFt !== undefined ? ceilingFt / FEET_PER_METER : isPark ? 0 : CLASS_B_CEILING_M);

  const transponderRequired =
    typeof props.transponderRequired === "boolean"
      ? props.transponderRequired
      : typeof props.transponder_required === "boolean"
        ? props.transponder_required
        : category === "transponder_e";

  const floorRaw =
    typeof props.floorLabel === "string"
      ? props.floorLabel
      : typeof props.floorRaw === "string"
        ? props.floorRaw
        : typeof props.floor_raw === "string"
          ? props.floor_raw
          : undefined;
  const ceilingRaw =
    typeof props.ceilingLabel === "string"
      ? props.ceilingLabel
      : typeof props.ceilingRaw === "string"
        ? props.ceilingRaw
        : typeof props.ceiling_raw === "string"
          ? props.ceiling_raw
          : undefined;

  const schedule = typeof props.schedule === "string" ? props.schedule : undefined;
  const notamOnly =
    typeof props.notamOnly === "boolean"
      ? props.notamOnly
      : typeof props.notam_only === "boolean"
        ? props.notam_only
        : schedule?.toLowerCase() === "notam";

  const normalized: AirspaceZoneProperties = {
    id:
      typeof props.id === "string" || typeof props.id === "number"
        ? String(props.id)
        : typeof props.adminAreaId === "string"
          ? props.adminAreaId
          : raw.id !== undefined
            ? String(raw.id)
            : `${category}-${index}`,
    name,
    zoneClass,
    category,
    floorM,
    ceilingM,
    weekdayOnly: inferWeekdayOnly(props),
    notamOnly,
    transponderRequired,
    floorFt: floorFt ?? Math.round(floorM * FEET_PER_METER),
    ceilingFt: ceilingFt ?? Math.round(ceilingM * FEET_PER_METER),
    floorRaw,
    ceilingRaw,
    floorLabel: floorRaw,
    ceilingLabel: ceilingRaw,
    schedule,
    timeOfDesignation:
      typeof props.timeOfDesignation === "string"
        ? props.timeOfDesignation
        : typeof props.time_of_designation === "string"
          ? props.time_of_designation
          : null,
    cyaActivities: Array.isArray(props.cyaActivities)
      ? props.cyaActivities.map(String)
      : Array.isArray(props.cya_activities)
        ? props.cya_activities.map(String)
        : undefined,
    parkId:
      typeof props.parkId === "string"
        ? props.parkId
        : typeof props.park_id === "string"
          ? props.park_id
          : typeof props.adminAreaId === "string"
            ? props.adminAreaId
            : undefined,
    province:
      typeof props.province === "string"
        ? props.province
        : typeof props.jurisdiction === "string"
          ? props.jurisdiction
          : undefined,
    accessStatus:
      typeof props.accessStatus === "string"
        ? props.accessStatus
        : typeof props.access_status === "string"
          ? props.access_status
          : undefined,
  };

  return {
    type: "Feature",
    id: raw.id ?? normalized.id,
    properties: normalized,
    geometry: geom,
  };
}

/** Normalizes any DAH 324 or NRCan parks GeoJSON FeatureCollection into a typed AirspaceZoneCollection. */
export function normalizeAirspaceCollection(raw: RawAirspaceCollection): AirspaceZoneCollection {
  const features: AirspaceZoneFeature[] = [];
  const rawFeatures = raw.features ?? [];
  for (let index = 0; index < rawFeatures.length; index += 1) {
    const normalized = normalizeAirspaceFeature(rawFeatures[index], index);
    if (normalized) features.push(normalized);
  }
  return {
    type: "FeatureCollection",
    metadata: raw.metadata,
    features,
  };
}

/** Combines multiple airspace/park GeoJSON collections into a single normalized FeatureCollection. */
export function mergeAirspaceCollections(
  ...collections: readonly RawAirspaceCollection[]
): AirspaceZoneCollection {
  const features: AirspaceZoneFeature[] = [];
  for (const collection of collections) {
    const normalized = normalizeAirspaceCollection(collection);
    features.push(...normalized.features);
  }
  return {
    type: "FeatureCollection",
    features,
  };
}

/** Whether an airspace zone is active on the selected day mode.
 *  Weekend mode opens weekday-only military blocks. */
export function isAirspaceZoneActive(
  feature: AirspaceZoneFeature,
  dayMode: AirspaceDayMode,
): boolean {
  if (dayMode === "weekend" && feature.properties.weekdayOnly) return false;
  return true;
}

/** Filters an AirspaceZoneCollection by dayMode, optional bounding box, maxFloorM, and categories. */
export function filterAirspaceCollection(
  collection: AirspaceZoneCollection | RawAirspaceCollection,
  options: AirspaceFilterOptions = {},
): AirspaceZoneCollection {
  const normalized = normalizeAirspaceCollection(collection);
  const dayMode = options.dayMode ?? "weekday";
  const includeParks = options.includeNationalParks ?? true;
  const includeSet = options.includeCategories ? new Set(options.includeCategories) : null;
  const excludeSet = options.excludeCategories ? new Set(options.excludeCategories) : null;

  const features = normalized.features.filter((feature) => {
    const { category, floorM } = feature.properties;
    if (!isAirspaceZoneActive(feature, dayMode)) return false;
    if (!includeParks && category === "national_park") return false;
    if (includeSet && !includeSet.has(category)) return false;
    if (excludeSet && excludeSet.has(category)) return false;
    if (
      options.maxFloorM !== undefined &&
      category !== "national_park" &&
      floorM > options.maxFloorM
    ) {
      return false;
    }
    if (options.bounds && !boundsIntersect(geometryBounds(feature.geometry), options.bounds)) {
      return false;
    }
    return true;
  });

  return {
    type: "FeatureCollection",
    metadata: normalized.metadata,
    features,
  };
}

/** Translucent 3D fill and crisp outline palette by aviation airspace category. */
export function airspaceCategoryStyle(category: AirspaceCategory): {
  fillColor: [number, number, number, number];
  lineColor: [number, number, number, number];
} {
  switch (category) {
    case "cyr":
    case "cyd":
    case "class_a_b":
    case "class_c":
    case "class_d":
      return {
        fillColor: [239, 68, 68, 27],
        lineColor: [252, 129, 129, 225],
      };
    case "class_e":
      return {
        fillColor: [56, 189, 248, 14],
        lineColor: [125, 211, 252, 165],
      };
    case "transponder_e":
      return {
        fillColor: [245, 158, 11, 23],
        lineColor: [252, 211, 77, 215],
      };
    case "cya_hazard":
      return {
        fillColor: [249, 115, 22, 17],
        lineColor: [251, 146, 60, 175],
      };
    case "cya_soaring":
      return {
        fillColor: [34, 211, 238, 17],
        lineColor: [103, 232, 249, 195],
      };
    case "national_park":
      return {
        fillColor: [16, 185, 129, 19],
        lineColor: [52, 211, 153, 220],
      };
  }
}

function formatAltitudeM(meters: number, raw?: string): string {
  if (raw) return raw;
  if (meters <= 0) return "SFC";
  const feet = Math.round(meters * FEET_PER_METER);
  return `${feet.toLocaleString("en-CA")} ft (${Math.round(meters).toLocaleString("en-CA")} m)`;
}

export function formatAirspaceBand(props: AirspaceZoneProperties): string {
  if (props.category === "national_park") {
    return "National Park · Launch/landing restricted";
  }
  const classTag =
    props.category === "transponder_e"
      ? "Class E (TRSP REQ)"
      : props.category === "class_e"
        ? "Class E"
        : props.category === "cyr"
          ? "CYR Restricted"
          : props.category === "cyd"
            ? "CYD Danger"
            : props.category === "cya_soaring"
              ? "CYA Soaring"
              : props.category === "cya_hazard"
                ? "CYA Advisory"
                : `Class ${props.zoneClass}`;
  const scheduleTag = props.weekdayOnly ? " · Mon–Fri" : "";
  return `${classTag} · ${formatAltitudeM(props.floorM, props.floorRaw)} to ${formatAltitudeM(props.ceilingM, props.ceilingRaw)}${scheduleTag}`;
}

function liftRing(
  ring: readonly (readonly number[])[],
  altitudeM: number,
): [number, number, number][] {
  return ring.map(([lng, lat]) => [lng, lat, altitudeM]);
}

/** Converts a normalized or raw airspace GeoJSON collection into pure 3D extruded
 *  prism geometry ready for any 3D renderer. */
export function buildAirspace3dPrisms(
  collection: AirspaceZoneCollection | RawAirspaceCollection,
  options: BuildAirspacePrismsOptions = {},
): AirspacePrism[] {
  const relief = options.relief ?? 1;
  const maxCeilingCapM = options.maxCeilingCapM ?? DEFAULT_PRISM_CEILING_CAP_M;
  const filtered = filterAirspaceCollection(collection, options);
  const prisms: AirspacePrism[] = [];

  for (let featureIndex = 0; featureIndex < filtered.features.length; featureIndex += 1) {
    const feature = filtered.features[featureIndex];
    const props = feature.properties;
    const isPark = props.category === "national_park";
    const floorM = Math.max(0, props.floorM);
    const visualCeilingM = isPark
      ? props.ceilingM > 0
        ? Math.min(props.ceilingM, maxCeilingCapM)
        : PARK_BORDER_HEIGHT_M
      : Math.max(floorM + MIN_PRISM_THICKNESS_M, Math.min(props.ceilingM, maxCeilingCapM));

    const scaledFloor = floorM * relief;
    const scaledCeiling = visualCeilingM * relief;
    const heightM = Math.max(1, scaledCeiling - scaledFloor);
    const { fillColor, lineColor } = airspaceCategoryStyle(props.category);
    const band = formatAirspaceBand(props);
    const zoneId = props.id ?? String(featureIndex);

    const polygons =
      feature.geometry.type === "Polygon"
        ? [feature.geometry.coordinates]
        : feature.geometry.coordinates;

    polygons.forEach((rings, partIndex) => {
      if (rings.length === 0 || rings[0].length < 3) return;
      const liftedRings = rings.map((ring) => liftRing(ring, scaledFloor));
      prisms.push({
        id: `${zoneId}-${partIndex}`,
        zoneId,
        name: props.name,
        zoneClass: props.zoneClass,
        category: props.category,
        band,
        floorM,
        ceilingM: props.ceilingM,
        heightM,
        weekdayOnly: props.weekdayOnly,
        transponderRequired: props.transponderRequired,
        polygon: liftedRings,
        bottomRing: liftedRings[0],
        topRing: liftRing(rings[0], scaledCeiling),
        fillColor,
        lineColor,
      });
    });
  }

  return prisms;
}

/** Builds a translucent horizontal sheet at the Canadian 12,500 ft / 3,810 m
 *  Class B ceiling spanning the active scene bounds. */
export function buildClassBCeilingSheet(
  bounds: FlightBounds,
  options: { altitudeM?: number; relief?: 1 | 1.5; padDeg?: number } = {},
): AirspaceCeilingSheet {
  const relief = options.relief ?? 1;
  const altitudeM = options.altitudeM ?? CLASS_B_CEILING_M;
  const z = altitudeM * relief;
  const [west, south, east, north] = expandBounds(bounds, options.padDeg ?? 0.25);
  const perimeter: [number, number, number][] = [
    [west, south, z],
    [east, south, z],
    [east, north, z],
    [west, north, z],
    [west, south, z],
  ];
  const lattice: AirspaceCeilingSheet["lattice"] = [];
  for (let line = 1; line <= CEILING_LATTICE_LINES; line += 1) {
    const t = line / (CEILING_LATTICE_LINES + 1);
    const lng = west + (east - west) * t;
    const lat = south + (north - south) * t;
    lattice.push(
      [
        [lng, south, z],
        [lng, north, z],
      ],
      [
        [west, lat, z],
        [east, lat, z],
      ],
    );
  }
  return {
    id: "canadian-class-b-ceiling",
    label: `${Math.round(altitudeM * FEET_PER_METER).toLocaleString("en-CA")} ft · Class B`,
    altitudeM,
    polygon: perimeter,
    perimeter,
    lattice,
    fillColor: [99, 102, 241, 22],
    lineColor: [129, 140, 248, 215],
  };
}
