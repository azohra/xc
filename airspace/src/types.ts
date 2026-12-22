import type { FlightBounds, LatLon } from "@azohra/xc.core";

// --- Airspace categories & GeoJSON zone contracts ---

export const airspaceCategories = [
  "cyr",
  "cyd",
  "class_a_b",
  "class_c",
  "class_d",
  "class_e",
  "transponder_e",
  "cya_hazard",
  "cya_soaring",
  "national_park",
] as const;
export type AirspaceCategory = (typeof airspaceCategories)[number];

export type AirspaceDayMode = "weekday" | "weekend";

export type AirspaceGeometry =
  | { type: "Polygon"; coordinates: number[][][] }
  | { type: "MultiPolygon"; coordinates: number[][][][] };

export type AirspaceZoneProperties = {
  id?: string;
  name: string;
  zoneClass: string;
  category: AirspaceCategory;
  floorM: number;
  ceilingM: number;
  weekdayOnly: boolean;
  notamOnly?: boolean;
  transponderRequired: boolean;
  floorFt?: number;
  ceilingFt?: number;
  floorRaw?: string;
  ceilingRaw?: string;
  floorLabel?: string;
  ceilingLabel?: string;
  schedule?: string;
  timeOfDesignation?: string | null;
  cyaActivities?: string[];
  parkId?: string;
  province?: string;
  accessStatus?: string;
};

export type AirspaceZoneFeature = {
  type: "Feature";
  id?: string | number;
  properties: AirspaceZoneProperties;
  geometry: AirspaceGeometry;
};

export type AirspaceZoneCollection = {
  type: "FeatureCollection";
  metadata?: Record<string, unknown>;
  features: AirspaceZoneFeature[];
};

export type RawAirspaceFeature = {
  type?: string;
  id?: string | number;
  properties?: Record<string, unknown> | null;
  geometry?: AirspaceGeometry | null;
};

export type RawAirspaceCollection = {
  type?: string;
  metadata?: Record<string, unknown>;
  features?: readonly RawAirspaceFeature[];
};

// --- Pure 3D prism & ceiling geometry contracts ---

export type AirspaceHoverInfo = {
  /** The zone's own `properties.id`, shared by every part of a multi-polygon. */
  id: string;
  name: string;
  zoneClass: string;
  category: AirspaceCategory;
  band: string;
  floorM: number;
  ceilingM: number;
  weekdayOnly: boolean;
  transponderRequired: boolean;
};

export type AirspacePrism = {
  /** Unique per polygon part: `${zoneId}-${partIndex}`. */
  id: string;
  /** The zone's own `properties.id`, shared by every part of a multi-polygon. */
  zoneId: string;
  name: string;
  zoneClass: string;
  category: AirspaceCategory;
  band: string;
  floorM: number;
  ceilingM: number;
  heightM: number;
  weekdayOnly: boolean;
  transponderRequired: boolean;
  /** Exterior ring (plus holes) with Z pinned to scaled floorM. */
  polygon: [number, number, number][][];
  /** Bottom and top perimeter rings for crisp edge outlines. */
  bottomRing: [number, number, number][];
  topRing: [number, number, number][];
  fillColor: [number, number, number, number];
  lineColor: [number, number, number, number];
};

export type AirspaceCeilingSheet = {
  id: string;
  label: string;
  altitudeM: number;
  polygon: [number, number, number][];
  perimeter: [number, number, number][];
  /** Interior grid segments that let the eye read the sheet as a level plane. */
  lattice: [from: [number, number, number], to: [number, number, number]][];
  fillColor: [number, number, number, number];
  lineColor: [number, number, number, number];
};

export type ClassBCeilingSheet = AirspaceCeilingSheet;

export type AirspaceFilterOptions = {
  dayMode?: AirspaceDayMode;
  bounds?: FlightBounds;
  maxFloorM?: number;
  includeNationalParks?: boolean;
  includeCategories?: readonly AirspaceCategory[];
  excludeCategories?: readonly AirspaceCategory[];
};

export type BuildAirspacePrismsOptions = AirspaceFilterOptions & {
  relief?: 1 | 1.5;
  /** Caps very high FL600 ceilings visually while keeping exact metadata for hover/audit. */
  maxCeilingCapM?: number;
};

// --- OpenAir parsing & export contracts ---

export type OpenAirParseOptions = {
  /** Number of segments used to approximate full 360-degree `DC` circles (default 64). */
  circleSegments?: number;
  /** Angular step in degrees for `DA` and `DB` circular arcs (default 5). */
  arcStepDeg?: number;
  /** Ground elevation baseline (m MSL) added when converting AGL limits without terrain (default 0). */
  defaultGroundBaselineM?: number;
};

export type OpenAirExportOptions = {
  dayMode: AirspaceDayMode;
  bounds?: FlightBounds;
  includeNationalParks?: boolean;
  maxFloorM?: number;
  headerTitle?: string;
};

// --- Spatial clearance grid contracts ---

export type AirspaceRules = {
  dayMode?: AirspaceDayMode;
  stayInCanada?: boolean;
  avoidTransponderE?: boolean;
  maxLegalAltitudeM?: number;
  avoidNationalParks?: boolean;
  avoidCyaHazard?: boolean;
  allowOverflyLowZones?: boolean;
};

export type AirspacePointCeiling = {
  ceilingM: number;
  blockedFromSurface: boolean;
  limiterName: string | null;
  limiterCategory: AirspaceCategory | null;
  inNationalPark: string | null;
  outsideCanada: boolean;
};

export type AirspaceClearanceResult = {
  clear: boolean;
  blocker: string | null;
  blockerCategory: AirspaceCategory | null;
  maxAllowedAltM: number;
  outsideCanada: boolean;
};

export type AirspaceIndex = {
  readonly zoneCount: number;
  pointCeilingM(lat: number, lon: number, rules?: AirspaceRules): AirspacePointCeiling;
  isPointClear(
    lat: number,
    lon: number,
    altM: number,
    rules?: AirspaceRules,
  ): AirspaceClearanceResult;
  pointBlocked(lat: number, lon: number, altM: number, rules?: AirspaceRules): boolean;
  segmentClearance(
    from: LatLon,
    to: LatLon,
    altM: number,
    rules?: AirspaceRules,
  ): AirspaceClearanceResult;
  segmentEffectiveCeilingM(
    from: LatLon,
    to: LatLon,
    groundElevM: number,
    blhTopAslM: number,
    rules?: AirspaceRules,
  ): AirspaceClearanceResult;
  listWeekdayZonesInBounds(bounds: FlightBounds): string[];
};

// --- Airspace & HPAC/FAI compliance auditing contracts ---

export type AirspaceEvent = {
  startSec: number;
  endSec: number;
  durationSec: number;
  name: string;
  zoneClass: string;
  category: AirspaceCategory;
  altitudeSource: "baro" | "gps" | "both";
  maxAltitudeM: number;
  maxExcursionM: number;
  floorM: number;
  ceilingM: number;
  weekdayOnly: boolean;
  transponderRequired: boolean;
  peakLngLat: [number, number];
};

export type AirspaceAuditResult = {
  dayMode: AirspaceDayMode;
  checkedZones: number;
  activeZones: number;
  events: AirspaceEvent[];
  hardIncursions: AirspaceEvent[];
  transponderEIncursions: AirspaceEvent[];
  cyaHazardEvents: AirspaceEvent[];
  cyaSoaringEvents: AirspaceEvent[];
  nationalParkEvents: AirspaceEvent[];
  parksOverflown: string[];
  takeoffInPark: string | null;
  landingInPark: string | null;
  classBCeilingM: number;
  classBCeilingFt: number;
  maxGpsAltitudeM: number;
  maxBaroAltitudeM: number | null;
  maxClassBExcursionGpsM: number;
  maxClassBExcursionBaroM: number | null;
  secondsAboveClassB: number;
  classBCompliant: boolean;
  usBorderCrossed: boolean;
  usBorderFirstCrossingSec: number | null;
  usBorderLabel: string | null;
  landingInUs: boolean;
  compliant: boolean;
};

export type ComplianceCheckStatus = "pass" | "warn" | "fail" | "info";

export type ComplianceCheckItem = {
  id: string;
  label: string;
  status: ComplianceCheckStatus;
  summary: string;
  detail?: string;
};

export type TowReleaseAudit = {
  evaluated: boolean;
  detected: boolean;
  groundElevationM: number;
  releaseSec: number | null;
  releaseAltitudeM: number | null;
  releaseAglM: number | null;
  baroReleaseAglM: number | null;
  limitAglM: number;
  compliant: boolean;
};

export type ClosureAudit = {
  applicable: boolean;
  routeType: string | null;
  gapM: number | null;
  limitM: number;
  closed: boolean | null;
};

export type CivilTwilightAudit = {
  landingMs: number;
  civilDuskMs: number | null;
  marginMin: number;
  solarElevationDeg: number;
  polarTwilight: boolean;
  compliant: boolean;
};

export type HpacComplianceReport = {
  overallStatus: ComplianceCheckStatus;
  dayMode: AirspaceDayMode;
  flightDate: string;
  launchMethod: "tow" | "foot" | "unknown";
  towRelease: TowReleaseAudit;
  airspace: AirspaceAuditResult;
  closure: ClosureAudit;
  civilTwilight: CivilTwilightAudit;
  gRecord: {
    present: boolean | null;
    lineCount: number | null;
  };
  checks: ComplianceCheckItem[];
};

export type FlightComplianceReport = HpacComplianceReport;
