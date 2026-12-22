import { degreesToRadians, radiansToDegrees } from "@azohra/meteo.core";
import {
  buildAirspace3dPrisms,
  buildClassBCeilingSheet,
  type AirspaceCategory,
  type AirspaceDayMode,
  type AirspaceHoverInfo,
  type AirspacePrism,
  type AirspaceZoneCollection,
  type ClassBCeilingSheet,
  type RawAirspaceCollection,
} from "@azohra/xc.airspace";
import {
  GHOST_CANOPY_RGB,
  GHOST_TRACK_RGB,
  METERS_PER_DEGREE_LATITUDE,
  clamp,
  computeGhostDelta,
  destinationPoint,
  fixColorsForTrack,
  formatAltitude,
  formatDeltaAltM,
  formatDeltaKm,
  formatSpeed,
  formatVario,
  groundAt,
  haversineDistanceKm,
  hexToRgb,
  metersPerDegreeLongitude,
  shortestArcDelta,
  shortPilotName,
  windBy,
  type CohesionRules,
  type FlightAnalysis,
  type FlightBounds,
  type GhostDelta,
  type GroundProfile,
  type PlannedRouteOverlay,
  type ReachContourOverlay,
  type Replay,
  type ReplayCameraMode,
  type ReplayOverlayOptions,
  type ReplaySite,
  type SceneCamera,
  type TowRoadOverlay,
  type TrackColorMode,
  type XcRouteOverlay,
} from "@azohra/xc.core";
import type { Layer, MapView } from "@deck.gl/core";
import type { MapLibreOverlayProps } from "@deck.gl/maplibre";
import type { DataFilterExtensionProps, PathStyleExtensionProps } from "@deck.gl/extensions";
import type { LineLayerProps, PathLayerProps, SolidPolygonLayerProps } from "@deck.gl/layers";
import { cameraView } from "./camera-view.js";
import {
  bankDeg,
  bodyToLocal,
  canopyAccentMesh,
  canopyMesh,
  cockpitPodMesh,
  gliderOrientation,
  gliderSilhouette,
  pilotBodyMesh,
  pitchDeg,
  suspensionLines,
  type GliderMesh,
  type SuspensionLine,
} from "./glider-mesh.js";

export type { CameraViewConstructor, CameraViewOptions } from "./camera-view.js";
export type { AirspaceHoverInfo, SceneCamera };

// --- Lazy deck.gl loader ---

export type DeckOverlayProps = Omit<MapLibreOverlayProps, "views"> & {
  views?: MapView | MapView[] | null;
};

export type DeckOverlay = Omit<
  InstanceType<Awaited<ReturnType<typeof importDeckBundleRaw>>["MapLibreOverlay"]>,
  "setProps"
> & {
  setProps(props: DeckOverlayProps): void;
};

export type DeckOverlayConstructor = new (props?: DeckOverlayProps) => DeckOverlay;

async function importDeckBundleRaw() {
  if (typeof window === "undefined") {
    throw new Error("deck.gl is browser-only.");
  }
  return import("./deck-bundle.js");
}

async function importDeckBundle() {
  const {
    AmbientLight,
    ColumnLayer,
    DataFilterExtension,
    DirectionalLight,
    IconLayer,
    LightingEffect,
    LineLayer,
    MapLibreOverlay,
    MapboxOverlay,
    MapView,
    PathLayer,
    PathStyleExtension,
    PolygonLayer,
    ScatterplotLayer,
    SimpleMeshLayer,
    SolidPolygonLayer,
    TextLayer,
    TripsLayer,
  } = await importDeckBundleRaw();
  return {
    AmbientLight,
    CameraView: cameraView(MapView),
    ColumnLayer,
    DataFilterExtension,
    DirectionalLight,
    IconLayer,
    LightingEffect,
    LineLayer,
    MapLibreOverlay: MapLibreOverlay as unknown as DeckOverlayConstructor,
    MapboxOverlay: MapboxOverlay as unknown as DeckOverlayConstructor,
    PathLayer,
    PathStyleExtension,
    PolygonLayer,
    ScatterplotLayer,
    SimpleMeshLayer,
    SolidPolygonLayer,
    TextLayer,
    TripsLayer,
  };
}

let deckBundlePromise: ReturnType<typeof importDeckBundle> | null = null;

export function loadDeck() {
  deckBundlePromise ??= importDeckBundle().catch((cause: unknown) => {
    deckBundlePromise = null;
    throw cause;
  });
  return deckBundlePromise;
}

export type DeckBundle = Awaited<ReturnType<typeof loadDeck>>;

/**
 * Applies the overlay's layers now. deck.gl otherwise holds them until its own
 * animation frame, which may run after MapLibre has drawn the new camera over
 * the old layers; `updateLayers` has no public name, so a deck.gl without it
 * falls back to that frame.
 */
export function applyDeckLayers(overlay: DeckOverlay) {
  const { _deck } = overlay as unknown as {
    _deck?: { layerManager?: { updateLayers?(): void } | null };
  };
  _deck?.layerManager?.updateLayers?.();
}

/** Builds a deck.gl LightingEffect aligned with the sun's azimuth and elevation. */
export function createFlightLighting(
  bundle: DeckBundle,
  sun: { azimuthDeg: number; elevationDeg: number } = { azimuthDeg: 215, elevationDeg: 45 },
) {
  const az = degreesToRadians(sun.azimuthDeg);
  const el = degreesToRadians(Math.max(10, sun.elevationDeg));
  const ambientLight = new bundle.AmbientLight({
    color: [255, 255, 255],
    intensity: 1.4,
  });
  const directionalLight = new bundle.DirectionalLight({
    color: [255, 250, 240],
    intensity: 2.2,
    direction: [-Math.sin(az) * Math.cos(el), -Math.cos(az) * Math.cos(el), -Math.sin(el)],
  });
  return new bundle.LightingEffect({ ambientLight, directionalLight });
}

// --- 3D Layer Constants & Helpers ---

export const GLIDER_MIN_PX = 24;
const RECENT_TRAIL_MS = 180_000;
const GLIDER_SPAN_M = 9.4;
const LABEL_ABOVE_GLIDER_M = 9;
const LABEL_CLEARANCE_PX = 76;
const THERMAL_BEACON_BOX_W_PX = 128;
const THERMAL_BEACON_BOX_H_PX = 28;
const THERMAL_BEACON_PILOT_CLEARANCE_PX = 105;
const TETHER_LABEL_BOX_W_PX = 114;
const TETHER_LABEL_BOX_H_PX = 24;
const MAX_THERMAL_BEACONS_DESKTOP = 2;
const MAX_THERMAL_BEACONS_MOBILE = 1;
const MOBILE_VIEWPORT_MAX_PX = 650;
const THERMAL_MIN_GAIN_M = 150;
const THERMAL_RING_RADIUS_M = 46;
const THERMAL_RING_SEGMENTS = 24;
const THERMAL_MAX_RINGS_PER_CLIMB = 6;
const DEFAULT_TETHER_MAX_KM = 5;
const SAME_THERMAL_KM = 0.4;
const MAX_CURTAIN_QUADS = 900;
const PICK_STEP_MS = 5_000;
// How far a glider may be enlarged before its lines, then its shadow, stop being
// worth drawing.
const LINES_MAX_ENLARGEMENT = 2.2;
const SHADOW_MAX_ENLARGEMENT = 1.5;
const PILOT_VIEW_LINE_GAP_MS = 20_000;
const SHADOW_MIN_SUN_DEG = 4;
// MapLibre's own field of view, which every camera but the pilot's keeps.
const MAP_VERTICAL_FOV_DEG = 36.87;
const AIRSPACE_EDGE_ALPHA = 105;
const AIRSPACE_HIGHLIGHT: [number, number, number, number] = [255, 255, 255, 65];
const AIRSPACE_CORNER_DEG = 20;
const AIRSPACE_CURVE_STEP_DEG = 25;
const AIRSPACE_MAX_EDGES_PER_PRISM = 48;

const TELEMETRY_CHARACTER_SET = [
  ...Array.from({ length: 95 }, (_, index) => String.fromCharCode(32 + index)),
  "°",
  "·",
  "−",
  "–",
  "—",
  "→",
  "↗",
  "’",
  "Δ",
];

const deckMesh = ({ indices, normals, positions, shades }: GliderMesh) => ({
  attributes: {
    colors: { size: 3, value: shades },
    normals: { size: 3, value: normals },
    positions: { size: 3, value: positions },
  },
  indices: { size: 1, value: indices },
});

const CLOTH = {
  ambient: 0.5,
  diffuse: 0.65,
  shininess: 12,
  specularColor: [40, 40, 40] as [number, number, number],
};

let cachedGliderGeometry: {
  canopy: ReturnType<typeof deckMesh>;
  canopyAccent: ReturnType<typeof deckMesh>;
  lines: ReturnType<typeof suspensionLines>;
  cockpitPod: ReturnType<typeof deckMesh>;
  pilotBody: ReturnType<typeof deckMesh>;
} | null = null;

function gliderGeometry() {
  if (cachedGliderGeometry) return cachedGliderGeometry;
  cachedGliderGeometry = {
    canopy: deckMesh(canopyMesh()),
    canopyAccent: deckMesh(canopyAccentMesh()),
    lines: suspensionLines(),
    cockpitPod: deckMesh(cockpitPodMesh()),
    pilotBody: deckMesh(pilotBodyMesh()),
  };
  return cachedGliderGeometry;
}

const dataFilterExtensions = new WeakMap<
  DeckBundle,
  InstanceType<DeckBundle["DataFilterExtension"]>
>();
const dashExtensions = new WeakMap<DeckBundle, InstanceType<DeckBundle["PathStyleExtension"]>>();

function getDataFilterExtension(bundle: DeckBundle) {
  let extension = dataFilterExtensions.get(bundle);
  if (!extension) {
    extension = new bundle.DataFilterExtension({ filterSize: 1 });
    dataFilterExtensions.set(bundle, extension);
  }
  return extension;
}

function getDashExtension(bundle: DeckBundle) {
  let extension = dashExtensions.get(bundle);
  if (!extension) {
    extension = new bundle.PathStyleExtension({ dash: true });
    dashExtensions.set(bundle, extension);
  }
  return extension;
}

type LineDatum = {
  source: [number, number, number];
  target: [number, number, number];
  color?: [number, number, number, number];
};

/** Turns body-frame points into map positions on one drawn glider. */
function placeOn(pose: ScaledPose) {
  const [lng, lat, altitude] = pose.position;
  const metresPerDegreeLng = metersPerDegreeLongitude(lat);
  return (point: [number, number, number]): [number, number, number] => {
    const [east, north, up] = bodyToLocal(
      [point[0] * pose.enlargement, point[1] * pose.enlargement, point[2] * pose.enlargement],
      pose.headingDeg,
      pose.bankDeg,
      pose.pitchDeg,
    );
    return [
      lng + east / metresPerDegreeLng,
      lat + north / METERS_PER_DEGREE_LATITUDE,
      altitude + up,
    ];
  };
}

function gliderLineData(positions: ScaledPose[]): LineDatum[] {
  const { lines } = gliderGeometry();
  return positions.flatMap((pose) => {
    const place = placeOn(pose);
    return lines.map(({ from, to }) => ({ source: place(from), target: place(to) }));
  });
}

type ScreenLine = {
  path: [[number, number, number], [number, number, number]];
  color: [number, number, number, number];
};

type CockpitLine = ScreenLine & { width: number };

/**
 * PathLayer props for a line of constant width on screen at any distance.
 *
 * deck.gl's other "pixel" widths hold only at the camera's focal distance. In
 * Pilot view that is a few metres, so lines at the pilot's hands would swell to
 * ropes and airspace kilometres off would thin to nothing. A billboarded path
 * keeps its width, but multiplied by the focal length in screen heights, which
 * `widthScale` cancels.
 */
function screenLine(verticalFovDeg = MAP_VERTICAL_FOV_DEG) {
  return {
    antialiasing: true,
    billboard: true,
    parameters: { depthWriteEnabled: false },
    widthScale: 2 * Math.tan(degreesToRadians(verticalFovDeg / 2)),
    widthUnits: "pixels" as const,
  };
}

function cockpitLineStyle({ row, stage }: SuspensionLine): Pick<CockpitLine, "color" | "width"> {
  if (stage === "gallery") return { color: [215, 224, 235, 135], width: 1 };
  if (row === "a") return { color: [215, 72, 62, 200], width: 1.4 };
  if (row === "brake") return { color: [234, 179, 8, 220], width: 1.4 };
  return { color: [48, 56, 68, 215], width: 1.4 };
}

function cockpitLineData(positions: ScaledPose[]): CockpitLine[] {
  const { lines } = gliderGeometry();
  return positions.flatMap((pose) => {
    const place = placeOn(pose);
    return lines.map((line) => ({
      path: [place(line.from), place(line.to)],
      ...cockpitLineStyle(line),
    }));
  });
}

function declutter<T>(
  items: T[],
  positionOf: (item: T) => [number, number, number],
  camera: SceneCamera,
  reserved: [number, number][] = [],
): T[] {
  const taken = [...reserved];
  const kept: T[] = [];
  for (const item of items) {
    const at = camera.project(positionOf(item));
    if (!at) continue;
    if (taken.every(([x, y]) => Math.hypot(at[0] - x, at[1] - y) > LABEL_CLEARANCE_PX)) {
      kept.push(item);
      taken.push(at);
    }
  }
  return kept;
}

type ScreenBox = {
  x: number;
  y: number;
  halfW: number;
  halfH: number;
};

function boxesOverlap(first: ScreenBox, second: ScreenBox): boolean {
  return (
    Math.abs(first.x - second.x) < first.halfW + second.halfW &&
    Math.abs(first.y - second.y) < first.halfH + second.halfH
  );
}

export type TetherDatum = {
  source: [number, number, number];
  target: [number, number, number];
  midpoint: [number, number, number];
  color: [number, number, number, number];
  textColor: [number, number, number];
  label: string;
  distanceKm: number;
  priority: number;
};

export function declutterTetherLabels(
  tethers: readonly TetherDatum[],
  camera: SceneCamera,
  reservedBoxes: readonly ScreenBox[] = [],
): TetherDatum[] {
  const halfW = camera.viewportWidth ? camera.viewportWidth / 2 + 40 : Infinity;
  const halfH = camera.viewportHeight ? camera.viewportHeight / 2 + 30 : Infinity;
  const kept: TetherDatum[] = [];
  const keptBoxes: ScreenBox[] = [];
  const ordered = [...tethers].sort(
    (a, b) => b.priority - a.priority || a.distanceKm - b.distanceKm,
  );

  for (const tether of ordered) {
    const at = camera.project(tether.midpoint);
    if (!at) continue;
    if (Math.abs(at[0]) > halfW || Math.abs(at[1]) > halfH) continue;
    const box: ScreenBox = {
      x: at[0],
      y: at[1],
      halfW: TETHER_LABEL_BOX_W_PX / 2,
      halfH: TETHER_LABEL_BOX_H_PX / 2,
    };
    if (
      reservedBoxes.some((other) => boxesOverlap(box, other)) ||
      keptBoxes.some((other) => boxesOverlap(box, other))
    ) {
      continue;
    }
    kept.push(tether);
    keptBoxes.push(box);
  }
  return kept;
}

export type SitePin = {
  position: [number, number, number];
  topPosition: [number, number, number];
  label: string;
  kind: "launch" | "lz";
};

const sitePinsByLayer = new WeakMap<Layer, readonly SitePin[]>();

function isLaunchFirst(pins: readonly SitePin[]): boolean {
  let seenLz = false;
  for (const pin of pins) {
    if (pin.kind === "lz") seenLz = true;
    else if (seenLz) return false;
  }
  return true;
}

export function declutterSiteLabels(
  pins: readonly SitePin[],
  camera: SceneCamera,
  reservedBoxes: readonly ScreenBox[] = [],
): SitePin[] {
  const halfW = camera.viewportWidth ? camera.viewportWidth / 2 + 40 : Infinity;
  const halfH = camera.viewportHeight ? camera.viewportHeight / 2 + 30 : Infinity;
  const kept: SitePin[] = [];
  const keptBoxes: ScreenBox[] = [];
  const ordered = isLaunchFirst(pins)
    ? pins
    : [...pins].sort((a, b) => Number(a.kind !== "launch") - Number(b.kind !== "launch"));

  for (const pin of ordered) {
    const at = camera.project(pin.topPosition);
    if (!at) continue;
    if (Math.abs(at[0]) > halfW || Math.abs(at[1]) > halfH) continue;
    const box: ScreenBox = {
      x: at[0],
      y: at[1] - 10,
      halfW: clamp(pin.label.length * 3.5 + 10, 40, 96),
      halfH: 12,
    };
    if (
      reservedBoxes.some((other) => boxesOverlap(box, other)) ||
      keptBoxes.some((other) => boxesOverlap(box, other))
    ) {
      continue;
    }
    kept.push(pin);
    keptBoxes.push(box);
  }
  return kept;
}

export type ThermalBeaconDatum = {
  flightId: string;
  gainM: number;
  lngLat: [number, number];
  startMs: number;
  position: [number, number, number];
  text: string;
  strong: boolean;
  isHero: boolean;
};

export function declutterThermalBeacons(
  candidates: readonly ThermalBeaconDatum[],
  camera: SceneCamera,
  reservedPoints: readonly [number, number][] = [],
): ThermalBeaconDatum[] {
  const width = camera.viewportWidth ?? 0;
  const height = camera.viewportHeight ?? 0;
  const maxCount =
    width > 0 && width <= MOBILE_VIEWPORT_MAX_PX
      ? MAX_THERMAL_BEACONS_MOBILE
      : MAX_THERMAL_BEACONS_DESKTOP;
  const halfW = width > 0 ? width / 2 : Infinity;
  const halfH = height > 0 ? height / 2 : Infinity;
  const kept: ThermalBeaconDatum[] = [];
  const keptScreen: [number, number][] = [];

  for (const candidate of candidates) {
    if (kept.length >= maxCount) break;
    const at = camera.project(candidate.position);
    if (!at) continue;
    if (Math.abs(at[0]) > halfW - 56 || at[1] < -halfH + 44 || at[1] > halfH - 96) {
      continue;
    }
    if (
      reservedPoints.some(
        ([rx, ry]) => Math.hypot(at[0] - rx, at[1] - ry) < THERMAL_BEACON_PILOT_CLEARANCE_PX,
      )
    ) {
      continue;
    }
    if (
      keptScreen.some(
        ([kx, ky]) =>
          Math.abs(at[0] - kx) < THERMAL_BEACON_BOX_W_PX &&
          Math.abs(at[1] - ky) < THERMAL_BEACON_BOX_H_PX,
      )
    ) {
      continue;
    }
    kept.push(candidate);
    keptScreen.push(at);
  }

  return kept;
}

type WindChip = {
  position: [number, number, number];
  screenDeg: number;
  steady: boolean;
  text: string;
};

function upwindOffset(item: Pick<WindChip, "screenDeg">, reach: number): [number, number] {
  const radians = (item.screenDeg * Math.PI) / 180;
  return [-Math.sin(radians) * reach, Math.cos(radians) * reach];
}

const VARIABLE_WIND_OFFSET: [number, number] = [-56, 6];

function declutterWindChips(
  chips: readonly WindChip[],
  camera: SceneCamera,
  reservedBoxes: readonly ScreenBox[],
): WindChip[] {
  const kept: WindChip[] = [];
  for (const chip of chips) {
    const origin = camera.project(chip.position);
    if (!origin) continue;
    const [ox, oy] = chip.steady ? upwindOffset(chip, 62) : VARIABLE_WIND_OFFSET;
    const chipBox: ScreenBox = {
      x: origin[0] + ox,
      y: origin[1] + oy,
      halfW: clamp(chip.text.length * 3.5 + 8, 28, 52),
      halfH: 8,
    };
    if (reservedBoxes.some((other) => boxesOverlap(chipBox, other))) continue;
    kept.push(chip);
  }
  return kept;
}

function arrayDataComparator<T>(sameItem: (a: T, b: T) => boolean) {
  return <LayerDataT>(next: LayerDataT, previous?: LayerDataT): boolean => {
    if (!Array.isArray(next) || !Array.isArray(previous) || next.length !== previous.length) {
      return false;
    }
    for (let index = 0; index < next.length; index += 1) {
      const a = next[index] as T;
      const b = previous[index] as T;
      if (a !== b && !sameItem(a, b)) return false;
    }
    return true;
  };
}

const sameSitePins = arrayDataComparator<SitePin>(
  (a, b) =>
    a.label === b.label &&
    a.kind === b.kind &&
    a.topPosition[0] === b.topPosition[0] &&
    a.topPosition[1] === b.topPosition[1] &&
    a.topPosition[2] === b.topPosition[2],
);

const sameThermalBeacons = arrayDataComparator<ThermalBeaconDatum>(
  (a, b) =>
    a.flightId === b.flightId &&
    a.startMs === b.startMs &&
    a.text === b.text &&
    a.strong === b.strong &&
    a.position[0] === b.position[0] &&
    a.position[1] === b.position[1] &&
    a.position[2] === b.position[2],
);

const sameWindChips = arrayDataComparator<WindChip>(
  (a, b) =>
    a.text === b.text &&
    a.steady === b.steady &&
    a.screenDeg === b.screenDeg &&
    a.position[0] === b.position[0] &&
    a.position[1] === b.position[1] &&
    a.position[2] === b.position[2],
);

export type PositionDatum = {
  altitudeM: number;
  bankDeg: number;
  color: [number, number, number];
  flightId: string;
  headingDeg: number;
  isGhost?: boolean;
  label: string;
  pilotName: string;
  pitchDeg: number;
  position: [number, number, number];
};

export type ScaledPose = PositionDatum & {
  enlargement: number;
};

export function scalePoses(
  poses: PositionDatum[],
  camera: SceneCamera,
  minPx = GLIDER_MIN_PX,
): ScaledPose[] {
  return poses.map((pose) => {
    const ppm = camera.pixelsPerMetreAt(pose.position);
    const rawEnlargement = ppm > 0 ? minPx / (GLIDER_SPAN_M * ppm) : 1;
    return {
      ...pose,
      enlargement: clamp(rawEnlargement, 1, 1800),
    };
  });
}

type TrackSegment = {
  path: Float64Array;
  timestamps: Float64Array;
  color: [number, number, number];
};

export type BinaryTrackLines = {
  /** Total segment count (fixCount - 1), preserving 100% of native fixes. */
  length: number;
  /** Zero-copy view of scaledPositions[0 .. (N-1)*3]. */
  sourcePositions: Float64Array;
  /** Zero-copy view of scaledPositions[3 .. N*3]. */
  targetPositions: Float64Array;
  /** Flat per-segment RGB colors, length = (N-1)*3. */
  colorsRgb: Uint8Array;
  /** End relative timestamp in ms per segment, length = N - 1. */
  endTimesMs: Float32Array;
};

export type BinaryLineLayerData = {
  length: number;
  attributes: {
    getSourcePosition: { value: Float64Array; size: 3 };
    getTargetPosition: { value: Float64Array; size: 3 };
    getColor: { value: Uint8Array; size: 3 };
    getFilterValue: { value: Float32Array; size: 1 };
  };
};

type CurtainQuad = {
  polygon: [
    [number, number, number],
    [number, number, number],
    [number, number, number],
    [number, number, number],
  ];
  color: [number, number, number, number];
  timeMs: number;
};

type GroundTrackSegment = {
  path: [[number, number, number], [number, number, number]];
  timeMs: number;
};

export type TrackPick = { flightId: string; position: [number, number, number]; relMs: number };

export type TrackDatum = {
  flightId: string;
  isGhost: boolean;
  segment: TrackSegment;
  data: [TrackSegment];
  lines: BinaryTrackLines;
  lineLayerData: BinaryLineLayerData;
  curtainQuads: CurtainQuad[];
  groundSegments: GroundTrackSegment[];
  picks: TrackPick[];
};

type PilotFrameLike = { position: [number, number, number] };

function sampledIndices(count: number, maxSegments: number): number[] {
  if (count < 2) return count === 1 ? [0] : [];
  const stride = Math.max(1, Math.ceil((count - 1) / maxSegments));
  const indices: number[] = [];
  for (let index = 0; index < count; index += stride) indices.push(index);
  if (indices.at(-1) !== count - 1) indices.push(count - 1);
  return indices;
}

export function buildTrackData({
  analyses,
  colorFor,
  fallbackGroundAt,
  groundProfiles,
  relief,
  replay,
  trackColorMode,
}: {
  analyses: Map<string, FlightAnalysis>;
  colorFor: (flightId: string) => string;
  fallbackGroundAt: (lngLat: [number, number]) => number | null;
  groundProfiles?: Map<string, GroundProfile>;
  relief: 1 | 1.5;
  replay: Replay;
  trackColorMode: TrackColorMode;
}): { byId: Map<string, TrackDatum>; allPicks: TrackPick[] } {
  const byId = new Map<string, TrackDatum>();
  const allPicks: TrackPick[] = [];

  for (const { flightId, isGhost = false } of replay.pilots) {
    const path = replay.pathFor(flightId);
    const fixCount = path.timesMs.length;
    const rawPositions = path.positions;
    const scaledPositions = relief === 1 ? rawPositions : new Float64Array(rawPositions.length);
    const altitudes = new Float64Array(fixCount);
    const profile = groundProfiles?.get(flightId) ?? null;
    const groundM = new Float32Array(fixCount).fill(Number.NaN);

    for (let index = 0; index < fixCount; index += 1) {
      const at = index * 3;
      const lng = rawPositions[at];
      const lat = rawPositions[at + 1];
      const alt = rawPositions[at + 2];
      altitudes[index] = alt;
      if (relief !== 1) {
        scaledPositions[at] = lng;
        scaledPositions[at + 1] = lat;
        scaledPositions[at + 2] = alt * relief;
      }
      if (profile) {
        const g = groundAt(profile, replay.startMs + path.timesMs[index]);
        if (g !== null) groundM[index] = g;
      }
    }

    const needTerrainFallback = !profile;
    const curtainIndices = sampledIndices(fixCount, MAX_CURTAIN_QUADS);
    if (needTerrainFallback) {
      for (const index of curtainIndices) {
        const at = index * 3;
        const sampled = fallbackGroundAt([rawPositions[at], rawPositions[at + 1]]);
        if (sampled !== null && Number.isFinite(sampled)) groundM[index] = sampled;
      }
      for (let cursor = 0; cursor < curtainIndices.length - 1; cursor += 1) {
        const i0 = curtainIndices[cursor];
        const i1 = curtainIndices[cursor + 1];
        const g0 = groundM[i0];
        const g1 = groundM[i1];
        if (!Number.isFinite(g0) || !Number.isFinite(g1)) continue;
        const span = i1 - i0;
        for (let idx = i0 + 1; idx < i1; idx += 1) {
          groundM[idx] = g0 + ((g1 - g0) * (idx - i0)) / span;
        }
      }
    }

    const pilotRgb = isGhost ? GHOST_TRACK_RGB : hexToRgb(colorFor(flightId));
    const fixColors = fixColorsForTrack({
      altitudes,
      analysis: analyses.get(flightId),
      groundM,
      mode: isGhost ? "ghost" : trackColorMode,
      pilotRgb,
      varioMs: path.varioMs,
    });

    const segmentCount = Math.max(0, fixCount - 1);
    const sourcePositions = scaledPositions.subarray(0, segmentCount * 3);
    const targetPositions = scaledPositions.subarray(3);
    const colorsRgb = new Uint8Array(segmentCount * 3);
    const endTimesMs = new Float32Array(segmentCount);
    for (let index = 0; index < segmentCount; index += 1) {
      const rgb = fixColors[index + 1];
      const at = index * 3;
      colorsRgb[at] = rgb[0];
      colorsRgb[at + 1] = rgb[1];
      colorsRgb[at + 2] = rgb[2];
      endTimesMs[index] = path.timesMs[index + 1];
    }
    const lines: BinaryTrackLines = {
      length: segmentCount,
      sourcePositions,
      targetPositions,
      colorsRgb,
      endTimesMs,
    };
    const lineLayerData: BinaryLineLayerData = {
      length: lines.length,
      attributes: {
        getSourcePosition: { value: lines.sourcePositions, size: 3 },
        getTargetPosition: { value: lines.targetPositions, size: 3 },
        getColor: { value: lines.colorsRgb, size: 3 },
        getFilterValue: { value: lines.endTimesMs, size: 1 },
      },
    };

    const curtainQuads: CurtainQuad[] = [];
    const groundSegments: GroundTrackSegment[] = [];
    if (!isGhost) {
      for (let cursor = 0; cursor < curtainIndices.length - 1; cursor += 1) {
        const i0 = curtainIndices[cursor];
        const i1 = curtainIndices[cursor + 1];
        const g0 = groundM[i0];
        const g1 = groundM[i1];
        if (!Number.isFinite(g0) || !Number.isFinite(g1)) continue;
        const a0 = i0 * 3;
        const a1 = i1 * 3;
        const lng0 = rawPositions[a0];
        const lat0 = rawPositions[a0 + 1];
        const lng1 = rawPositions[a1];
        const lat1 = rawPositions[a1 + 1];
        const alt0 = rawPositions[a0 + 2];
        const alt1 = rawPositions[a1 + 2];
        const gz0 = g0 * relief;
        const gz1 = g1 * relief;
        groundSegments.push({
          path: [
            [lng0, lat0, gz0 + 2.5],
            [lng1, lat1, gz1 + 2.5],
          ],
          timeMs: path.timesMs[i1],
        });
        if (alt0 <= g0 + 2 && alt1 <= g1 + 2) continue;
        const rgb = fixColors[i1];
        curtainQuads.push({
          polygon: [
            [lng0, lat0, Math.max(alt0 * relief, gz0)],
            [lng1, lat1, Math.max(alt1 * relief, gz1)],
            [lng1, lat1, gz1],
            [lng0, lat0, gz0],
          ],
          color: [rgb[0], rgb[1], rgb[2], 46],
          timeMs: path.timesMs[i1],
        });
      }
    }

    const segment: TrackSegment = {
      path: scaledPositions,
      timestamps: path.timesMs,
      color: pilotRgb,
    };

    const picks: TrackPick[] = [];
    let nextPick = -Infinity;
    for (let index = 0; index < fixCount; index += 1) {
      if (path.timesMs[index] < nextPick) continue;
      nextPick = path.timesMs[index] + PICK_STEP_MS;
      const at = index * 3;
      const pick: TrackPick = {
        flightId,
        position: [scaledPositions[at], scaledPositions[at + 1], scaledPositions[at + 2]],
        relMs: path.timesMs[index],
      };
      picks.push(pick);
      allPicks.push(pick);
    }

    byId.set(flightId, {
      flightId,
      isGhost,
      segment,
      data: [segment],
      lines,
      lineLayerData,
      curtainQuads,
      groundSegments,
      picks,
    });
  }

  return { byId, allPicks };
}

export function buildPickLayer({
  allPicks,
  bundle,
  onFollowPilot,
  onPilotHover,
  onSeek,
  replayStartMs,
}: {
  allPicks: TrackPick[];
  bundle: DeckBundle;
  onFollowPilot: (flightId: string) => void;
  onPilotHover: (hovering: boolean) => void;
  onSeek: (tMs: number) => void;
  replayStartMs: number;
}): Layer {
  return new bundle.ScatterplotLayer<TrackPick>({
    id: "flight-track-picks",
    data: allPicks,
    getFillColor: [255, 255, 255, 1],
    getPosition: (item) => item.position,
    getRadius: 7,
    radiusUnits: "pixels",
    onClick: (info) => {
      const pick = info.object as TrackPick | undefined;
      if (!pick) return;
      onFollowPilot(pick.flightId);
      onSeek(replayStartMs + pick.relMs);
    },
    onHover: (info) => onPilotHover(Boolean(info.object)),
    pickable: true,
  });
}

/** Hero pilot's unflown future route preview, faint and dashed. */
export function buildGhostLayers({
  bundle,
  followId,
  overlayScale,
  trackData,
}: {
  bundle: DeckBundle;
  followId: string | null;
  overlayScale: number;
  trackData: Map<string, TrackDatum>;
}): Layer[] {
  const dashExtension = getDashExtension(bundle);
  const hero = followId ? trackData.get(followId) : undefined;
  return (hero ? [hero] : []).map((datum) => {
    const props: PathLayerProps<TrackSegment> & PathStyleExtensionProps<TrackSegment> = {
      id: `flight-route-ghost-${datum.flightId}`,
      data: datum.data,
      getPath: (item) => item.path as unknown as number[],
      getColor: [226, 232, 240, 88],
      getDashArray: [2, 3],
      getWidth: Math.max(0.75, 1.2 * overlayScale),
      dashJustified: false,
      extensions: [dashExtension],
      widthUnits: "pixels",
    };
    return new bundle.PathLayer<TrackSegment>(props);
  });
}

/** Translucent luminescent dashed/ribbon ghost-race trails + live ghost glider
 *  meshes & delta-km / delta-alt telemetry badges. */
export function buildGhostRaceLayers({
  bundle,
  followId,
  ghostPoses,
  overlayScale,
  relMs,
  replay,
  timeMs,
  trackData,
}: {
  bundle: DeckBundle;
  followId: string | null;
  ghostPoses: ScaledPose[];
  overlayScale: number;
  relMs: number;
  replay: Replay;
  timeMs: number;
  trackData: Map<string, TrackDatum>;
}): { layers: Layer[]; deltas: GhostDelta[] } {
  const ghostData = [...trackData.values()].filter((datum) => datum.isGhost);
  if (ghostData.length === 0) return { layers: [], deltas: [] };

  const dashExtension = getDashExtension(bundle);
  const filterExt = getDataFilterExtension(bundle);
  const { LineLayer, PathLayer, SimpleMeshLayer, TextLayer } = bundle;
  const layers: Layer[] = [];

  for (const datum of ghostData) {
    const fullProps: PathLayerProps<TrackSegment> & PathStyleExtensionProps<TrackSegment> = {
      id: `flight-ghost-race-full-${datum.flightId}`,
      data: datum.data,
      getPath: (item) => item.path as unknown as number[],
      getColor: [...datum.segment.color, 65],
      getDashArray: [3, 3],
      getWidth: Math.max(1.0, 1.4 * overlayScale),
      dashJustified: false,
      extensions: [dashExtension],
      widthUnits: "pixels",
    };
    layers.push(new PathLayer<TrackSegment>(fullProps));

    const ribbonProps: LineLayerProps<unknown> & DataFilterExtensionProps<unknown> = {
      id: `flight-ghost-race-ribbon-${datum.flightId}`,
      data: datum.lineLayerData,
      colorFormat: "RGB",
      opacity: 155 / 255,
      getWidth: Math.max(1.6, 2.6 * overlayScale),
      widthUnits: "pixels",
      extensions: [filterExt],
      filterRange: [-1, relMs],
    };
    layers.push(new LineLayer<unknown, DataFilterExtensionProps<unknown>>(ribbonProps));
  }

  const deltas: GhostDelta[] = [];
  if (followId) {
    for (const datum of ghostData) {
      deltas.push(computeGhostDelta(replay, followId, datum.flightId, timeMs));
    }
  }
  const deltaById = new Map(deltas.map((d) => [d.ghostId, d]));

  if (ghostPoses.length > 0) {
    const orientation = (item: ScaledPose) =>
      gliderOrientation(item.headingDeg, item.bankDeg, item.pitchDeg);
    layers.push(
      new SimpleMeshLayer<ScaledPose>({
        id: "flight-ghost-gliders-canopy",
        data: ghostPoses,
        getColor: [...GHOST_CANOPY_RGB, 165],
        getOrientation: orientation,
        getPosition: (item) => item.position,
        material: CLOTH,
        mesh: gliderGeometry().canopy,
        getScale: (item) => [item.enlargement, item.enlargement, item.enlargement],
        parameters: { depthWriteEnabled: false },
      }),
      new TextLayer<ScaledPose>({
        id: "flight-ghost-delta-labels",
        data: ghostPoses,
        background: true,
        backgroundBorderRadius: 3,
        backgroundPadding: [4, 2],
        billboard: true,
        characterSet: TELEMETRY_CHARACTER_SET,
        fontWeight: 700,
        getAlignmentBaseline: "bottom",
        getBackgroundColor: [11, 22, 36, 195],
        getBorderColor: [...GHOST_TRACK_RGB, 185],
        getBorderWidth: 1,
        getColor: [207, 250, 254],
        getPixelOffset: [0, -6],
        getPosition: (item) => [
          item.position[0],
          item.position[1],
          item.position[2] + LABEL_ABOVE_GLIDER_M * item.enlargement,
        ],
        getSize: 10.5,
        getText: (item) => {
          const delta = deltaById.get(item.flightId);
          if (!delta) return `${shortPilotName(item.pilotName)}\nGhost`;
          return `${shortPilotName(item.pilotName)} (Ghost)\n${formatDeltaKm(delta.deltaKm)} · ${formatDeltaAltM(delta.deltaAltM)}`;
        },
        getTextAnchor: "middle",
        lineHeight: 1.15,
        parameters: { depthCompare: "always" },
        sizeUnits: "pixels",
      }),
    );
  }

  return { layers, deltas };
}

function thermalCircleRing(
  center: [number, number],
  altitudeZ: number,
  radiusM: number,
): [number, number, number][] {
  const ring: [number, number, number][] = [];
  for (let step = 0; step <= THERMAL_RING_SEGMENTS; step += 1) {
    const bearing = (step / THERMAL_RING_SEGMENTS) * 360;
    const [lng, lat] = destinationPoint(center, bearing, radiusM);
    ring.push([lng, lat, altitudeZ]);
  }
  return ring;
}

export function buildThermalLayers({
  analyses,
  bundle,
  followId,
  relief,
  replay,
}: {
  analyses: Map<string, FlightAnalysis>;
  bundle: DeckBundle;
  followId: string | null;
  relief: 1 | 1.5;
  replay: Replay;
}): { layers: Layer[]; beacons: ThermalBeaconDatum[] } {
  type SpineDatum = {
    path: [number, number, number][];
    color: [number, number, number, number];
    width: number;
  };
  type RingDatum = {
    path: [number, number, number][];
    color: [number, number, number, number];
  };

  const spines: SpineDatum[] = [];
  const rings: RingDatum[] = [];
  const candidateBeacons: ThermalBeaconDatum[] = [];
  const windVectors: LineDatum[] = [];

  for (const { flightId, isGhost } of replay.pilots) {
    if (isGhost) continue;
    const analysis = analyses.get(flightId);
    if (!analysis) continue;
    const path = replay.pathFor(flightId);
    const isHero = flightId === followId;

    for (const climb of analysis.climbs) {
      if (climb.gainM < THERMAL_MIN_GAIN_M) continue;
      const strong = climb.averageMs >= 2.2;
      const baseRgb: [number, number, number] = strong ? [251, 191, 36] : [52, 211, 153];
      let spinePoints: [number, number, number][];
      if (climb.circles.length >= 2) {
        spinePoints = climb.circles.map((circle) => [
          circle.lngLat[0],
          circle.lngLat[1],
          circle.altitudeM * relief,
        ]);
      } else {
        const s = climb.startIndex * 3;
        const t = climb.topIndex * 3;
        spinePoints = [
          [path.positions[s], path.positions[s + 1], path.positions[s + 2] * relief],
          [path.positions[t], path.positions[t + 1], path.positions[t + 2] * relief],
        ];
      }
      spines.push({
        path: spinePoints,
        color: [...baseRgb, isHero ? 215 : 120],
        width: isHero ? 3.5 : 2,
      });

      const ringSource =
        climb.circles.length > 0
          ? climb.circles
          : [
              {
                lngLat: [spinePoints[0][0], spinePoints[0][1]] as [number, number],
                altitudeM: climb.baseM,
              },
              {
                lngLat: [spinePoints.at(-1)![0], spinePoints.at(-1)![1]] as [number, number],
                altitudeM: climb.topM,
              },
            ];
      const ringStep = Math.max(1, Math.ceil(ringSource.length / THERMAL_MAX_RINGS_PER_CLIMB));
      for (let idx = 0; idx < ringSource.length; idx += ringStep) {
        const circle = ringSource[idx];
        rings.push({
          path: thermalCircleRing(circle.lngLat, circle.altitudeM * relief, THERMAL_RING_RADIUS_M),
          color: [...baseRgb, isHero ? 125 : 65],
        });
      }

      const topPoint = spinePoints.at(-1)!;
      if (isHero && climb.gainM >= 250) {
        candidateBeacons.push({
          flightId,
          gainM: climb.gainM,
          lngLat: [topPoint[0], topPoint[1]],
          startMs: climb.startMs,
          position: [topPoint[0], topPoint[1], (climb.topM + 36) * relief],
          text: `+${formatAltitude(climb.gainM)} · ${formatVario(climb.averageMs)}`,
          strong,
          isHero,
        });
      }

      if (climb.wind && climb.wind.speedKmh >= 4) {
        const midCircle = climb.circles[Math.floor(climb.circles.length / 2)];
        const anchorLngLat: [number, number] = midCircle
          ? midCircle.lngLat
          : [topPoint[0], topPoint[1]];
        const windZ = climb.wind.altitudeM * relief;
        const downwindDeg = (climb.wind.fromDeg + 180) % 360;
        const shaftM = clamp(180 + climb.wind.speedKmh * 18, 180, 900);
        const headLngLat = destinationPoint(anchorLngLat, downwindDeg, shaftM);
        const barbM = Math.min(180, shaftM * 0.28);
        const barbLeft = destinationPoint(headLngLat, downwindDeg + 150, barbM);
        const barbRight = destinationPoint(headLngLat, downwindDeg - 150, barbM);
        const vectorColor: [number, number, number, number] = isHero
          ? [56, 189, 248, 225]
          : [56, 189, 248, 125];
        const anchor3d: [number, number, number] = [anchorLngLat[0], anchorLngLat[1], windZ];
        const head3d: [number, number, number] = [headLngLat[0], headLngLat[1], windZ];
        windVectors.push(
          { source: anchor3d, target: head3d, color: vectorColor },
          { source: head3d, target: [barbLeft[0], barbLeft[1], windZ], color: vectorColor },
          { source: head3d, target: [barbRight[0], barbRight[1], windZ], color: vectorColor },
        );
      }
    }
  }

  if (spines.length === 0) return { layers: [], beacons: [] };

  const MIN_BEACON_SEPARATION_KM = 4.5;
  const MAX_GEO_CANDIDATES = 12;
  const beacons: ThermalBeaconDatum[] = [];
  for (const candidate of [...candidateBeacons].sort((a, b) => b.gainM - a.gainM)) {
    if (beacons.length >= MAX_GEO_CANDIDATES) break;
    const candidateCoord = { latitude: candidate.lngLat[1], longitude: candidate.lngLat[0] };
    const tooClose = beacons.some(
      (existing) =>
        haversineDistanceKm(
          { latitude: existing.lngLat[1], longitude: existing.lngLat[0] },
          candidateCoord,
        ) < MIN_BEACON_SEPARATION_KM,
    );
    if (!tooClose) beacons.push(candidate);
  }

  const { LineLayer, PathLayer } = bundle;
  const layers: Layer[] = [
    new PathLayer<RingDatum>({
      id: "flight-thermal-rings",
      data: rings,
      getPath: (item) => item.path,
      getColor: (item) => item.color,
      getWidth: 1.4,
      widthUnits: "pixels",
      parameters: { depthWriteEnabled: false },
    }),
    new PathLayer<SpineDatum>({
      id: "flight-thermal-spines",
      data: spines,
      getPath: (item) => item.path,
      getColor: (item) => item.color,
      getWidth: (item) => item.width,
      widthUnits: "pixels",
      capRounded: true,
      jointRounded: true,
    }),
  ];

  if (windVectors.length > 0) {
    layers.push(
      new LineLayer<LineDatum>({
        id: "flight-thermal-wind-arrows",
        data: windVectors,
        getSourcePosition: (item) => item.source,
        getTargetPosition: (item) => item.target,
        getColor: (item) => item.color ?? [56, 189, 248, 220],
        getWidth: 2.2,
        widthUnits: "pixels",
      }),
    );
  }

  return { layers, beacons };
}

/** Ribs up a prism's walls: one at every corner, and one for each stretch of
 *  curve that has turned as far, so an arc keeps an even dozen or so. */
function verticalEdges(prism: AirspacePrism): ScreenLine[] {
  const { bottomRing, topRing } = prism;
  const [first] = bottomRing;
  const last = bottomRing.at(-1);
  if (!first || !last) return [];
  const count =
    first[0] === last[0] && first[1] === last[1] ? bottomRing.length - 1 : bottomRing.length;
  if (count < 3) return [];

  const eastScale = Math.cos(degreesToRadians(first[1]));
  const ahead = Array.from({ length: count }, (_, index) => {
    const [lng, lat] = bottomRing[index];
    const next = bottomRing[(index + 1) % count];
    const east = (next[0] - lng) * eastScale;
    const north = next[1] - lat;
    return { bearing: radiansToDegrees(Math.atan2(east, north)), length: Math.hypot(east, north) };
  });
  // A coastline or river border turns sharply at every vertex; spacing the ribs
  // keeps such a wall from filling in.
  const minSpacing =
    ahead.reduce((sum, { length }) => sum + length, 0) / AIRSPACE_MAX_EDGES_PER_PRISM;
  const color: [number, number, number, number] = [
    prism.lineColor[0],
    prism.lineColor[1],
    prism.lineColor[2],
    AIRSPACE_EDGE_ALPHA,
  ];
  const edges: ScreenLine[] = [];
  let turned = 0;
  let travelled = Infinity;
  for (let index = 0; index < count; index += 1) {
    const before = ahead[(index + count - 1) % count];
    const turn = shortestArcDelta(before.bearing, ahead[index].bearing);
    turned += turn;
    const isCorner = Math.abs(turn) >= AIRSPACE_CORNER_DEG;
    if ((isCorner || Math.abs(turned) >= AIRSPACE_CURVE_STEP_DEG) && travelled >= minSpacing) {
      edges.push({ path: [bottomRing[index], topRing[index]], color });
      turned = 0;
      travelled = 0;
    }
    travelled += ahead[index].length;
  }
  return edges;
}

/** 3D extruded airspace volumes & optional 12,500 ft Class B ceiling sheet built from @azohra/xc.airspace prisms. */
export function buildAirspaceLayers({
  bounds,
  bundle,
  collection,
  dayMode = "weekday",
  excludeCategories,
  includeCategories,
  includeNationalParks = true,
  maxCeilingCapM,
  maxFloorM,
  onHoverAirspace,
  prisms: prebuiltPrisms,
  relief = 1,
  showCeilingSheet = false,
}: {
  bounds?: FlightBounds;
  bundle: DeckBundle;
  collection?: AirspaceZoneCollection | RawAirspaceCollection | null;
  dayMode?: AirspaceDayMode;
  excludeCategories?: readonly AirspaceCategory[];
  includeCategories?: readonly AirspaceCategory[];
  includeNationalParks?: boolean;
  maxCeilingCapM?: number;
  maxFloorM?: number;
  onHoverAirspace?: (info: AirspaceHoverInfo | null) => void;
  prisms?: AirspacePrism[];
  relief?: 1 | 1.5;
  showCeilingSheet?: boolean;
}): Layer[] {
  const prisms =
    prebuiltPrisms ??
    (collection
      ? buildAirspace3dPrisms(collection, {
          bounds,
          dayMode,
          excludeCategories,
          includeCategories,
          includeNationalParks,
          maxCeilingCapM,
          maxFloorM,
          relief,
        })
      : []);

  const { PathLayer, PolygonLayer, SolidPolygonLayer, TextLayer } = bundle;
  const layers: Layer[] = [];
  const outline = screenLine();

  const volumePrisms = prisms.filter((p) => p.category !== "national_park");
  const parkPrisms = prisms.filter((p) => p.category === "national_park");

  const handleHover = onHoverAirspace
    ? (info: { object?: unknown }) => {
        const prism = info.object as AirspacePrism | undefined;
        onHoverAirspace(
          prism
            ? {
                name: prism.name,
                zoneClass: prism.zoneClass,
                category: prism.category,
                band: prism.band,
                floorM: prism.floorM,
                ceilingM: prism.ceilingM,
                weekdayOnly: prism.weekdayOnly,
                transponderRequired: prism.transponderRequired,
              }
            : null,
        );
      }
    : undefined;

  // Picking is what lights up the hovered volume, with or without a listener.
  const hover = {
    autoHighlight: true,
    highlightColor: AIRSPACE_HIGHLIGHT,
    pickable: true,
    onHover: handleHover,
  };

  if (volumePrisms.length > 0) {
    layers.push(
      new PolygonLayer<AirspacePrism>({
        id: "flight-airspace-prisms",
        data: volumePrisms,
        extruded: true,
        filled: true,
        stroked: false,
        wireframe: false,
        getPolygon: (item) => item.polygon,
        getElevation: (item) => item.heightM,
        getFillColor: (item) => item.fillColor,
        parameters: { cullMode: "none", depthWriteEnabled: false },
        ...hover,
      }),
      new PathLayer<AirspacePrism>({
        id: "flight-airspace-top-lines",
        data: volumePrisms,
        getPath: (item) => item.topRing,
        getColor: (item) => item.lineColor,
        getWidth: 1.8,
        ...outline,
      }),
      new PathLayer<AirspacePrism>({
        id: "flight-airspace-bottom-lines",
        data: volumePrisms,
        getPath: (item) => item.bottomRing,
        getColor: (item) => [item.lineColor[0], item.lineColor[1], item.lineColor[2], 145],
        getWidth: 1.1,
        ...outline,
      }),
      new PathLayer<ScreenLine>({
        id: "flight-airspace-vertical-edges",
        data: volumePrisms.flatMap(verticalEdges),
        getColor: (edge) => edge.color,
        getPath: (edge) => edge.path,
        getWidth: 1.1,
        ...outline,
      }),
    );
  }

  if (parkPrisms.length > 0) {
    layers.push(
      new PolygonLayer<AirspacePrism>({
        id: "flight-airspace-parks-fill",
        data: parkPrisms,
        extruded: true,
        filled: true,
        stroked: false,
        getPolygon: (item) => item.polygon,
        getElevation: (item) => item.heightM,
        getFillColor: (item) => item.fillColor,
        parameters: { cullMode: "none", depthWriteEnabled: false },
        ...hover,
      }),
      new PathLayer<AirspacePrism>({
        id: "flight-airspace-parks-border",
        data: parkPrisms,
        getPath: (item) => item.topRing,
        getColor: (item) => item.lineColor,
        getWidth: 2.0,
        ...outline,
      }),
    );
  }

  if (showCeilingSheet && bounds) {
    const sheet = buildClassBCeilingSheet(bounds, { relief });
    layers.push(
      new SolidPolygonLayer<ClassBCeilingSheet>({
        id: "flight-airspace-class-b-sheet",
        data: [sheet],
        _full3d: true,
        extruded: false,
        filled: true,
        getPolygon: (item) => item.polygon,
        getFillColor: (item) => item.fillColor,
        parameters: { cullMode: "none", depthWriteEnabled: false },
      }),
      new PathLayer<ClassBCeilingSheet>({
        id: "flight-airspace-class-b-border",
        data: [sheet],
        getPath: (item) => item.perimeter,
        getColor: (item) => item.lineColor,
        getWidth: 1.8,
        ...outline,
      }),
      new PathLayer<ClassBCeilingSheet["lattice"][number]>({
        id: "flight-airspace-class-b-lattice",
        data: sheet.lattice,
        getColor: [sheet.lineColor[0], sheet.lineColor[1], sheet.lineColor[2], 70],
        getPath: (segment) => segment,
        getWidth: 1,
        ...outline,
      }),
      new TextLayer<[number, number, number]>({
        id: "flight-airspace-class-b-labels",
        // One per corner, so whichever is in view names the sheet.
        data: sheet.perimeter.slice(0, 4),
        background: true,
        backgroundBorderRadius: 3,
        backgroundPadding: [5, 2],
        billboard: true,
        characterSet: TELEMETRY_CHARACTER_SET,
        fontWeight: 700,
        getAlignmentBaseline: "bottom",
        getBackgroundColor: [22, 20, 48, 205],
        getBorderColor: sheet.lineColor,
        getBorderWidth: 1,
        getColor: [224, 231, 255],
        getPixelOffset: [0, -6],
        getPosition: (corner) => corner,
        getSize: 11,
        getText: () => sheet.label,
        getTextAnchor: "middle",
        sizeUnits: "pixels",
      }),
    );
  }

  return layers;
}

/** Launch sites & landing zones pinned onto 3D terrain. */
export function buildSiteLayers({
  bundle,
  groundZAt,
  relief,
  sites,
}: {
  bundle: DeckBundle;
  groundZAt: (lngLat: [number, number]) => number | null;
  relief: 1 | 1.5;
  sites: readonly ReplaySite[];
}): Layer[] {
  if (sites.length === 0) return [];

  const pins: SitePin[] = [];
  for (const site of sites) {
    const launchZ =
      groundZAt([site.launchLongitude, site.launchLatitude]) ??
      (site.launchElevationM ?? 1100) * relief;
    pins.push({
      position: [site.launchLongitude, site.launchLatitude, launchZ + 4],
      topPosition: [site.launchLongitude, site.launchLatitude, launchZ + 42 * relief],
      label: site.name,
      kind: "launch",
    });
    for (const lz of site.landingZones) {
      const lzZ = groundZAt([lz.longitude, lz.latitude]) ?? 550 * relief;
      pins.push({
        position: [lz.longitude, lz.latitude, lzZ + 4],
        topPosition: [lz.longitude, lz.latitude, lzZ + 24 * relief],
        label: `LZ · ${lz.label}`,
        kind: "lz",
      });
    }
  }

  pins.sort((a, b) => Number(a.kind !== "launch") - Number(b.kind !== "launch"));
  const siteCharacterSet = [
    ...new Set([...TELEMETRY_CHARACTER_SET, ...pins.flatMap((pin) => Array.from(pin.label))]),
  ];

  const { LineLayer, ScatterplotLayer, TextLayer } = bundle;
  const labelsLayer = new TextLayer<SitePin>({
    id: "flight-sites-labels",
    data: pins,
    dataComparator: sameSitePins,
    background: true,
    backgroundBorderRadius: 2,
    backgroundPadding: [4, 1],
    billboard: true,
    characterSet: siteCharacterSet,
    fontWeight: 600,
    getAlignmentBaseline: "bottom",
    getBackgroundColor: [11, 16, 23, 180],
    getBorderColor: (item) => (item.kind === "launch" ? [56, 189, 248, 130] : [251, 191, 36, 130]),
    getBorderWidth: 1,
    getColor: (item) => (item.kind === "launch" ? [224, 242, 254] : [254, 243, 199]),
    getPosition: (item) => item.topPosition,
    getSize: 10,
    getText: (item) => item.label,
    getTextAnchor: "middle",
    sizeUnits: "pixels",
  });
  sitePinsByLayer.set(labelsLayer, pins);
  return [
    new LineLayer<SitePin>({
      id: "flight-sites-stems",
      data: pins,
      getSourcePosition: (item) => item.position,
      getTargetPosition: (item) => item.topPosition,
      getColor: (item) => (item.kind === "launch" ? [56, 189, 248, 175] : [251, 191, 36, 155]),
      getWidth: 1.5,
      widthUnits: "pixels",
    }),
    new ScatterplotLayer<SitePin>({
      id: "flight-sites-discs",
      data: pins,
      getPosition: (item) => item.position,
      getFillColor: (item) => (item.kind === "launch" ? [56, 189, 248, 220] : [251, 191, 36, 200]),
      getLineColor: [11, 16, 23, 230],
      getLineWidth: 1.5,
      lineWidthUnits: "pixels",
      stroked: true,
      getRadius: (item) => (item.kind === "launch" ? 5 : 4.5),
      radiusUnits: "pixels",
    }),
    labelsLayer,
  ];
}

/** 3D vertical turnpoint cylinders and scored XC route legs with screen-space label decluttering. */
export function buildXcRouteLayers({
  bundle,
  camera,
  groundZAt,
  relief,
  xcRoute,
}: {
  bundle: DeckBundle;
  camera?: SceneCamera;
  groundZAt: (lngLat: [number, number]) => number | null;
  relief: 1 | 1.5;
  xcRoute: XcRouteOverlay | null;
}): Layer[] {
  if (!xcRoute) return [];

  type CylinderDatum = {
    position: [number, number, number];
    topPosition: [number, number, number];
    elevation: number;
    label: string;
    fillColor: [number, number, number, number];
    textColor: [number, number, number];
  };

  const cylinders: CylinderDatum[] = xcRoute.turnpoints.map((tp) => {
    const groundZ = groundZAt(tp.lngLat) ?? 500 * relief;
    const altZ = (tp.altitudeM ?? 1800) * relief;
    const baseZ = Math.min(groundZ, altZ - 120 * relief);
    const topZ = Math.max(altZ + 180 * relief, baseZ + 280 * relief);
    const isEndpoint = tp.kind === "start" || tp.kind === "finish";
    const isClosing = tp.kind === "closing-in" || tp.kind === "closing-out";
    return {
      position: [tp.lngLat[0], tp.lngLat[1], baseZ],
      topPosition: [tp.lngLat[0], tp.lngLat[1], topZ + 24 * relief],
      elevation: topZ - baseZ,
      label: tp.label,
      fillColor: isClosing
        ? [251, 113, 133, 72]
        : isEndpoint
          ? [56, 189, 248, 72]
          : [250, 204, 21, 76],
      textColor: isClosing ? [254, 205, 211] : isEndpoint ? [186, 230, 253] : [254, 240, 138],
    };
  });

  const legLines: LineDatum[] = xcRoute.legs.map((leg) => ({
    source: [leg.from[0], leg.from[1], leg.from[2] * relief],
    target: [leg.to[0], leg.to[1], leg.to[2] * relief],
    color: [250, 204, 21, 235],
  }));

  if (xcRoute.closingGap) {
    legLines.push({
      source: [
        xcRoute.closingGap.from[0],
        xcRoute.closingGap.from[1],
        xcRoute.closingGap.from[2] * relief,
      ],
      target: [
        xcRoute.closingGap.to[0],
        xcRoute.closingGap.to[1],
        xcRoute.closingGap.to[2] * relief,
      ],
      color: [251, 113, 133, 215],
    });
  }

  type LegLabel = { position: [number, number, number]; text: string };
  const rawLegLabels: LegLabel[] = xcRoute.legs
    .filter((leg) => leg.distanceKm >= 0.5)
    .map((leg) => ({
      position: [
        (leg.from[0] + leg.to[0]) / 2,
        (leg.from[1] + leg.to[1]) / 2,
        ((leg.from[2] + leg.to[2]) / 2 + 45) * relief,
      ],
      text: `${leg.distanceKm.toFixed(1)} km`,
    }));

  // Prioritize Start/Finish/Goal labels and drop colliding intermediate labels when zoomed out.
  const prioritizedCylinders = [...cylinders].sort((a, b) => {
    const rank = (label: string) =>
      label === "Start" || label === "Finish" || label === "Goal" ? 0 : 1;
    return rank(a.label) - rank(b.label);
  });
  const visibleTpLabels = camera
    ? declutter(prioritizedCylinders, (item) => item.topPosition, camera)
    : prioritizedCylinders;
  const tpReserved: [number, number][] = camera
    ? visibleTpLabels
        .map((item) => camera.project(item.topPosition))
        .filter((pt): pt is [number, number] => pt !== null)
    : [];
  const visibleLegLabels = camera
    ? declutter(rawLegLabels, (item) => item.position, camera, tpReserved)
    : rawLegLabels;

  const { ColumnLayer, LineLayer, TextLayer } = bundle;
  return [
    new ColumnLayer<CylinderDatum>({
      id: "flight-xc-turnpoints",
      data: cylinders,
      diskResolution: 28,
      radius: 130,
      extruded: true,
      getPosition: (item) => item.position,
      getElevation: (item) => item.elevation,
      getFillColor: (item) => item.fillColor,
      parameters: { cullMode: "none", depthWriteEnabled: false },
    }),
    new LineLayer<LineDatum>({
      id: "flight-xc-legs",
      data: legLines,
      getSourcePosition: (item) => item.source,
      getTargetPosition: (item) => item.target,
      getColor: (item) => item.color ?? [250, 204, 21, 235],
      getWidth: 2.4,
      widthUnits: "pixels",
    }),
    new TextLayer<LegLabel>({
      id: "flight-xc-leg-labels",
      data: visibleLegLabels,
      background: true,
      backgroundBorderRadius: 2,
      backgroundPadding: [4, 1],
      billboard: true,
      characterSet: TELEMETRY_CHARACTER_SET,
      fontWeight: 700,
      getAlignmentBaseline: "center",
      getBackgroundColor: [11, 16, 23, 195],
      getColor: [254, 240, 138],
      getPosition: (item) => item.position,
      getSize: 10,
      getText: (item) => item.text,
      getTextAnchor: "middle",
      sizeUnits: "pixels",
    }),
    new TextLayer<CylinderDatum>({
      id: "flight-xc-tp-labels",
      data: visibleTpLabels,
      background: true,
      backgroundBorderRadius: 3,
      backgroundPadding: [4, 2],
      billboard: true,
      characterSet: "auto",
      fontWeight: 700,
      getAlignmentBaseline: "bottom",
      getBackgroundColor: [11, 16, 23, 210],
      getBorderColor: (item) => [item.textColor[0], item.textColor[1], item.textColor[2], 180],
      getBorderWidth: 1,
      getColor: (item) => item.textColor,
      getPosition: (item) => item.topPosition,
      getSize: 11,
      getText: (item) => item.label,
      getTextAnchor: "middle",
      parameters: { depthCompare: "always" },
      sizeUnits: "pixels",
    }),
  ];
}

/** Optional prairie/corridor tow-road highlight lines draped onto the terrain. */
export function buildTowRoadLayers({
  bundle,
  groundZAt,
  relief = 1,
  towRoads,
}: {
  bundle: DeckBundle;
  groundZAt?: (lngLat: [number, number]) => number | null;
  relief?: 1 | 1.5;
  towRoads: readonly TowRoadOverlay[];
}): Layer[] {
  if (towRoads.length === 0) return [];
  type TowRoadDatum = {
    id: string;
    name: string;
    path: [number, number, number][];
    midpoint: [number, number, number];
    color: [number, number, number, number];
  };
  const data: TowRoadDatum[] = [];
  for (const road of towRoads) {
    if (road.coordinates.length < 2) continue;
    const path: [number, number, number][] = road.coordinates.map((coord) => {
      const z =
        coord.length === 3
          ? coord[2] * relief
          : (groundZAt?.([coord[0], coord[1]]) ?? 650 * relief) + 8;
      return [coord[0], coord[1], z];
    });
    const mid = path[Math.floor(path.length / 2)];
    data.push({
      id: road.id,
      name: road.name,
      path,
      midpoint: [mid[0], mid[1], mid[2] + 24 * relief],
      color: road.color ?? [251, 191, 36, 235],
    });
  }
  if (data.length === 0) return [];
  const { PathLayer, TextLayer } = bundle;
  return [
    new PathLayer<TowRoadDatum>({
      id: "flight-tow-roads",
      data,
      getPath: (item) => item.path,
      getColor: (item) => item.color,
      getWidth: 4,
      widthUnits: "pixels",
      capRounded: true,
      jointRounded: true,
    }),
    new TextLayer<TowRoadDatum>({
      id: "flight-tow-road-labels",
      data,
      background: true,
      backgroundBorderRadius: 2,
      backgroundPadding: [4, 1],
      billboard: true,
      characterSet: "auto",
      fontWeight: 700,
      getAlignmentBaseline: "bottom",
      getBackgroundColor: [11, 16, 23, 200],
      getBorderColor: [251, 191, 36, 175],
      getBorderWidth: 1,
      getColor: [254, 243, 199],
      getPosition: (item) => item.midpoint,
      getSize: 10.5,
      getText: (item) => item.name,
      getTextAnchor: "middle",
      sizeUnits: "pixels",
    }),
  ];
}

/** Planned route ribbon, waypoint observation cylinders, and labels. */
export function buildPlannedRouteLayers({
  bundle,
  groundZAt,
  plannedRoute,
  relief = 1,
}: {
  bundle: DeckBundle;
  groundZAt?: (lngLat: [number, number]) => number | null;
  plannedRoute: PlannedRouteOverlay | null;
  relief?: 1 | 1.5;
}): Layer[] {
  if (!plannedRoute || plannedRoute.path.length < 2) return [];

  const dashExt = getDashExtension(bundle);
  const scaledPath: [number, number, number][] = plannedRoute.path.map(([lng, lat, alt]) => [
    lng,
    lat,
    alt * relief,
  ]);
  const routeColor = plannedRoute.color ?? [168, 85, 247, 235];

  type WaypointCylinder = {
    position: [number, number, number];
    topPosition: [number, number, number];
    elevation: number;
    radius: number;
    label: string;
    fillColor: [number, number, number, number];
  };

  const cylinders: WaypointCylinder[] = plannedRoute.waypoints.map((wp) => {
    const baseZ = groundZAt?.(wp.lngLat) ?? 500 * relief;
    const topAlt = (wp.altitudeM ?? 2400) * relief;
    const height = Math.max(250 * relief, topAlt - baseZ);
    return {
      position: [wp.lngLat[0], wp.lngLat[1], baseZ],
      topPosition: [wp.lngLat[0], wp.lngLat[1], baseZ + height + 30 * relief],
      elevation: height,
      radius: wp.radiusM ?? 400,
      label: wp.label,
      fillColor:
        wp.kind === "goal" || wp.kind === "landing"
          ? [52, 211, 153, 64]
          : wp.kind === "tow-release"
            ? [251, 191, 36, 64]
            : [168, 85, 247, 58],
    };
  });

  const { ColumnLayer, PathLayer, TextLayer } = bundle;
  const pathProps: PathLayerProps<{ path: [number, number, number][] }> &
    PathStyleExtensionProps<{ path: [number, number, number][] }> = {
    id: "flight-planned-route-path",
    data: [{ path: scaledPath }],
    getPath: (item) => item.path,
    getColor: routeColor,
    getWidth: 3.2,
    getDashArray: [6, 3],
    dashJustified: false,
    extensions: [dashExt],
    widthUnits: "pixels",
    capRounded: true,
    jointRounded: true,
  };

  const layers: Layer[] = [new PathLayer(pathProps)];
  if (cylinders.length > 0) {
    layers.push(
      new ColumnLayer<WaypointCylinder>({
        id: "flight-planned-route-waypoints",
        data: cylinders,
        diskResolution: 32,
        extruded: true,
        getPosition: (item) => item.position,
        getElevation: (item) => item.elevation,
        getFillColor: (item) => item.fillColor,
        radius: cylinders[0]?.radius ?? 400,
        parameters: { cullMode: "none", depthWriteEnabled: false },
      }),
      new TextLayer<WaypointCylinder>({
        id: "flight-planned-route-labels",
        data: cylinders,
        background: true,
        backgroundBorderRadius: 3,
        backgroundPadding: [4, 2],
        billboard: true,
        characterSet: "auto",
        fontWeight: 700,
        getAlignmentBaseline: "bottom",
        getBackgroundColor: [18, 14, 34, 205],
        getBorderColor: [192, 132, 252, 185],
        getBorderWidth: 1,
        getColor: [243, 232, 255],
        getPosition: (item) => item.topPosition,
        getSize: 11,
        getText: (item) => item.label,
        getTextAnchor: "middle",
        parameters: { depthCompare: "always" },
        sizeUnits: "pixels",
      }),
    );
  }
  return layers;
}

/** Reach contour polygons with translucent fills and outlines. */
export function buildReachContourLayers({
  bundle,
  reachContours,
  relief = 1,
}: {
  bundle: DeckBundle;
  reachContours: readonly ReachContourOverlay[];
  relief?: 1 | 1.5;
}): Layer[] {
  if (reachContours.length === 0) return [];
  type ContourDatum = {
    id: string;
    label: string;
    polygon: [number, number, number][][];
    outline: [number, number, number][];
    fillColor: [number, number, number, number];
    lineColor: [number, number, number, number];
  };
  const data: ContourDatum[] = [];
  for (const contour of reachContours) {
    if (contour.polygon.length === 0 || contour.polygon[0].length < 3) continue;
    const z = (contour.altitudeM ?? 1200) * relief;
    const lifted = contour.polygon.map((ring) =>
      ring.map((pt): [number, number, number] => [
        pt[0],
        pt[1],
        pt.length === 3 ? pt[2] * relief : z,
      ]),
    );
    data.push({
      id: contour.id,
      label: contour.label,
      polygon: lifted,
      outline: lifted[0],
      fillColor: contour.fillColor ?? [56, 189, 248, 28],
      lineColor: contour.lineColor ?? [125, 211, 252, 195],
    });
  }
  if (data.length === 0) return [];
  const { PathLayer, PolygonLayer } = bundle;
  return [
    new PolygonLayer<ContourDatum>({
      id: "flight-reach-contours-fill",
      data,
      extruded: false,
      filled: true,
      stroked: false,
      getPolygon: (item) => item.polygon,
      getFillColor: (item) => item.fillColor,
      parameters: { cullMode: "none", depthWriteEnabled: false },
    }),
    new PathLayer<ContourDatum>({
      id: "flight-reach-contours-outline",
      data,
      getPath: (item) => item.outline,
      getColor: (item) => item.lineColor,
      getWidth: 1.8,
      widthUnits: "pixels",
    }),
  ];
}

// --- Glider Shadows & Poses ---

const SILHOUETTE = gliderSilhouette();

const ARROW_PX = 48;
function windArrowAtlas() {
  const canvas = document.createElement("canvas");
  canvas.width = ARROW_PX;
  canvas.height = ARROW_PX;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const arrow = new Path2D("M24 3 L39 25 L29 25 L29 45 L19 45 L19 25 L9 25 Z");
  context.lineJoin = "round";
  context.lineWidth = 5;
  context.strokeStyle = "#101d30";
  context.stroke(arrow);
  context.fillStyle = "#ffffff";
  context.fill(arrow);
  return {
    iconAtlas: canvas as unknown as string,
    iconMapping: { arrow: { height: ARROW_PX, width: ARROW_PX, x: 0, y: 0 } },
  };
}
const WIND_ARROW = typeof document === "undefined" ? null : windArrowAtlas();

type ShadowFeature = {
  type: "Feature";
  properties: Record<string, never>;
  geometry: { type: "Polygon"; coordinates: [number, number][][] };
};

export function gliderShadows(
  poses: ScaledPose[],
  sun: { azimuthDeg: number; elevationDeg: number },
  groundAtTerrain: (lngLat: [number, number]) => number | null,
): { type: "FeatureCollection"; features: ShadowFeature[] } {
  const features: ShadowFeature[] = [];
  if (sun.elevationDeg < SHADOW_MIN_SUN_DEG) return { features, type: "FeatureCollection" };
  const azimuth = (sun.azimuthDeg * Math.PI) / 180;
  const reach = 1 / Math.tan((sun.elevationDeg * Math.PI) / 180);
  const away = [-Math.sin(azimuth) * reach, -Math.cos(azimuth) * reach];
  for (const pose of poses) {
    if (pose.isGhost || pose.enlargement > SHADOW_MAX_ENLARGEMENT) continue;
    const [longitude, latitude, altitude] = pose.position;
    const metresPerDegreeLng = metersPerDegreeLongitude(latitude);
    const at = (east: number, north: number): [number, number] => [
      longitude + east / metresPerDegreeLng,
      latitude + north / METERS_PER_DEGREE_LATITUDE,
    ];
    let ground = groundAtTerrain([longitude, latitude]);
    if (ground === null) continue;
    for (let pass = 0; pass < 3; pass += 1) {
      const height = altitude - ground;
      const next = groundAtTerrain(at(away[0] * height, away[1] * height));
      if (next === null) break;
      ground = next;
    }
    if (altitude <= ground) continue;
    const ring = SILHOUETTE.map((point) => {
      const [east, north, up] = bodyToLocal(
        [point[0] * pose.enlargement, point[1] * pose.enlargement, point[2] * pose.enlargement],
        pose.headingDeg,
        pose.bankDeg,
        pose.pitchDeg,
      );
      const height = altitude + up - ground;
      return at(east + away[0] * height, north + away[1] * height);
    });
    ring.push(ring[0]);
    features.push({
      geometry: { coordinates: [ring], type: "Polygon" },
      properties: {},
      type: "Feature",
    });
  }
  return { features, type: "FeatureCollection" };
}

export function pilotPoses({
  colorFor,
  followId,
  relief = 1,
  replay,
  timeMs,
}: {
  colorFor: (flightId: string) => string;
  followId: string | null;
  relief?: 1 | 1.5;
  replay: Replay;
  timeMs: number;
}): PositionDatum[] {
  return replay.pilots.flatMap(({ flightId, summary, isGhost }) => {
    const frame = replay.frameAt(flightId, timeMs);
    if (!frame.airborne) return [];
    return [
      {
        altitudeM: frame.altitudeM,
        bankDeg: bankDeg(frame.speedKmh, frame.turnRateDegS),
        flightId,
        headingDeg: frame.headingDeg,
        isGhost,
        pilotName: summary.pilotName,
        pitchDeg: pitchDeg(frame.varioMs, frame.speedKmh),
        position: [frame.lngLat[0], frame.lngLat[1], frame.altitudeM * relief],
        color: isGhost ? GHOST_TRACK_RGB : hexToRgb(colorFor(flightId)),
        label:
          flightId === followId
            ? `${shortPilotName(summary.pilotName)}\n${formatAltitude(frame.altitudeM)}`
            : shortPilotName(summary.pilotName),
      },
    ];
  });
}

/** Returns the last GPU-revealed vertex and RGB colour for a binary track at `activeRelMs`. */
export function lastRevealedVertex(
  lines: BinaryTrackLines,
  activeRelMs: number,
  firstTimeMs = 0,
): { point: [number, number, number]; color: [number, number, number] } | null {
  if (lines.length === 0 || activeRelMs < firstTimeMs) return null;
  if (activeRelMs < lines.endTimesMs[0]) {
    return {
      point: [lines.sourcePositions[0], lines.sourcePositions[1], lines.sourcePositions[2]],
      color: [lines.colorsRgb[0], lines.colorsRgb[1], lines.colorsRgb[2]],
    };
  }
  let low = 0;
  let high = lines.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (lines.endTimesMs[mid] <= activeRelMs) low = mid;
    else high = mid - 1;
  }
  const offset = low * 3;
  return {
    point: [
      lines.targetPositions[offset],
      lines.targetPositions[offset + 1],
      lines.targetPositions[offset + 2],
    ],
    color: [lines.colorsRgb[offset], lines.colorsRgb[offset + 1], lines.colorsRgb[offset + 2]],
  };
}

export type ReplayStaticLayers = {
  ghostLayers: Layer[];
  pickLayer: Layer | null;
  thermalBeacons: ThermalBeaconDatum[];
  thermalLayers: Layer[];
  airspaceLayers: Layer[];
  siteLayers: Layer[];
  xcRouteLayers: Layer[];
  towRoadLayers?: Layer[];
  plannedRouteLayers?: Layer[];
  reachContourLayers?: Layer[];
};

export function buildReplayLayers({
  analyses,
  bearing,
  bundle,
  camera,
  cameraMode,
  cohesionRules,
  followId,
  groundProfiles,
  groundZAt,
  onFollowPilot,
  onPilotHover,
  onSeek,
  overlayScale,
  overlays,
  positions,
  previewMs,
  relief,
  replay,
  staticLayers,
  timeMs,
  trackData,
}: {
  analyses: Map<string, FlightAnalysis>;
  bearing: number;
  bundle: DeckBundle;
  camera: SceneCamera;
  cameraMode: ReplayCameraMode;
  cohesionRules?: CohesionRules | null;
  followId: string | null;
  groundProfiles?: Map<string, GroundProfile>;
  groundZAt: (lngLat: [number, number]) => number | null;
  onFollowPilot: (flightId: string) => void;
  onPilotHover: (hovering: boolean) => void;
  onSeek: (tMs: number) => void;
  overlayScale: number;
  overlays: ReplayOverlayOptions;
  positions: ScaledPose[];
  previewMs: number | null;
  relief: 1 | 1.5;
  replay: Replay;
  staticLayers: ReplayStaticLayers;
  timeMs: number;
  trackData: Map<string, TrackDatum>;
}): Layer[] {
  const relMs = timeMs - replay.startMs;
  const {
    IconLayer,
    LineLayer,
    PathLayer,
    ScatterplotLayer,
    SimpleMeshLayer,
    SolidPolygonLayer,
    TextLayer,
    TripsLayer,
  } = bundle;
  const filterExt = getDataFilterExtension(bundle);
  const inFpv = cameraMode === "fpv";

  const livePositions = positions.filter((pose) => !pose.isGhost);
  const ghostPositions = positions.filter((pose) => pose.isGhost);

  // 1. GPU-filtered full-resolution binary 3D flight paths for non-ghost pilots.
  const historyLayers: Layer[] = [];
  for (const datum of trackData.values()) {
    if (datum.isGhost) continue;
    const hero = datum.flightId === followId;
    const fromHarness = hero && inFpv;
    const activeRelMs = fromHarness ? relMs - PILOT_VIEW_LINE_GAP_MS : relMs;
    const alpha = fromHarness ? 175 : hero ? 245 : 135;
    const props: LineLayerProps<unknown> & DataFilterExtensionProps<unknown> = {
      id: `flight-history-colored-${datum.flightId}`,
      data: datum.lineLayerData,
      colorFormat: "RGB",
      opacity: alpha / 255,
      getWidth: Math.max(1, (fromHarness ? 1.8 : hero ? 3.2 : 1.7) * overlayScale),
      widthUnits: "pixels",
      extensions: [filterExt],
      filterRange: [-1, activeRelMs],
      updateTriggers: { opacity: [hero, fromHarness] },
    };
    historyLayers.push(new LineLayer<unknown, DataFilterExtensionProps<unknown>>(props));
  }

  // Ghost-race layers (translucent ribbons + ghost glider + delta-km/delta-alt badges).
  const ghostRace =
    overlays.ghosts !== false && !inFpv
      ? buildGhostRaceLayers({
          bundle,
          followId,
          ghostPoses: ghostPositions,
          overlayScale,
          relMs,
          replay,
          timeMs,
          trackData,
        })
      : { layers: [], deltas: [] };

  // Tip bridge welding each airborne pilot to the latest GPU-revealed segment.
  const tipSegments: LineDatum[] = [];
  for (const pose of livePositions) {
    const hero = pose.flightId === followId;
    if (hero && inFpv) continue;
    const datum = trackData.get(pose.flightId);
    if (!datum) continue;
    const firstTimeMs = datum.segment.timestamps[0] ?? 0;
    const last = lastRevealedVertex(datum.lines, relMs, firstTimeMs);
    if (!last) continue;
    tipSegments.push({
      source: last.point,
      target: pose.position,
      color: [last.color[0], last.color[1], last.color[2], hero ? 245 : 135],
    });
  }
  const tipLayer =
    tipSegments.length > 0
      ? [
          new LineLayer<LineDatum>({
            id: "flight-history-live-tips",
            data: tipSegments,
            getSourcePosition: (item) => item.source,
            getTargetPosition: (item) => item.target,
            getColor: (item) => item.color ?? [255, 255, 255, 230],
            getWidth: Math.max(1.2, 3.0 * overlayScale),
            widthUnits: "pixels",
          }),
        ]
      : [];

  const wakeLayers = [...trackData.values()]
    .filter((datum) => !datum.isGhost && datum.flightId !== followId)
    .map(
      (datum) =>
        new TripsLayer<TrackSegment>({
          id: `flight-wake-${datum.flightId}`,
          data: datum.data,
          getPath: (item) => item.path as unknown as number[],
          getTimestamps: (item) => item.timestamps as unknown as number[],
          getColor: [...datum.segment.color, 235],
          getWidth: Math.max(1.1, 2.3 * overlayScale),
          currentTime: relMs,
          trailLength: RECENT_TRAIL_MS,
          fadeTrail: true,
          widthUnits: "pixels",
          capRounded: true,
          jointRounded: true,
        }),
    );

  // 2. GPU-filtered 3D AGL curtain + draped ground track beneath followed flight.
  const curtainLayers: Layer[] = [];
  const heroDatum = followId ? trackData.get(followId) : undefined;
  if (overlays.curtain && !inFpv && heroDatum) {
    if (heroDatum.groundSegments.length > 0) {
      const groundProps: PathLayerProps<GroundTrackSegment> &
        DataFilterExtensionProps<GroundTrackSegment> = {
        id: `flight-ground-track-${heroDatum.flightId}`,
        data: heroDatum.groundSegments,
        getPath: (item) => item.path,
        getColor: [7, 13, 22, 155],
        getWidth: Math.max(1.8, 3.0 * overlayScale),
        widthUnits: "pixels",
        capRounded: true,
        jointRounded: true,
        extensions: [filterExt],
        getFilterValue: (item) => item.timeMs,
        filterRange: [-1, relMs],
      };
      curtainLayers.push(new PathLayer<GroundTrackSegment>(groundProps));
    }
    if (heroDatum.curtainQuads.length > 0) {
      const curtainProps: SolidPolygonLayerProps<CurtainQuad> &
        DataFilterExtensionProps<CurtainQuad> = {
        id: `flight-agl-curtain-${heroDatum.flightId}`,
        data: heroDatum.curtainQuads,
        _full3d: true,
        extruded: false,
        filled: true,
        getPolygon: (item) => item.polygon,
        getFillColor: (item) => item.color,
        parameters: { cullMode: "none", depthWriteEnabled: false },
        extensions: [filterExt],
        getFilterValue: (item) => item.timeMs,
        filterRange: [-1, relMs],
      };
      curtainLayers.push(new SolidPolygonLayer<CurtainQuad>(curtainProps));
    }
  }

  // 3. Altitude drop-stems + ground-shadow discs beneath every airborne live glider.
  type DropAnchor = {
    glider: [number, number, number];
    ground: [number, number, number];
    color: [number, number, number];
    radiusM: number;
    isHero: boolean;
  };
  const dropAnchors: DropAnchor[] = [];
  if (!inFpv) {
    for (const pose of livePositions) {
      const profile = groundProfiles?.get(pose.flightId) ?? null;
      const profileG = profile ? groundAt(profile, timeMs) : null;
      const groundZ =
        profileG !== null ? profileG * relief : groundZAt([pose.position[0], pose.position[1]]);
      if (groundZ === null || pose.position[2] <= groundZ + 3) continue;
      dropAnchors.push({
        glider: pose.position,
        ground: [pose.position[0], pose.position[1], groundZ + 2.5],
        color: pose.color,
        radiusM: Math.max(11, 7.5 * pose.enlargement),
        isHero: pose.flightId === followId,
      });
    }
  }
  const dropLayers: Layer[] =
    dropAnchors.length > 0
      ? [
          new LineLayer<DropAnchor>({
            id: "flight-glider-drop-stems",
            data: dropAnchors,
            getSourcePosition: (item) => item.ground,
            getTargetPosition: (item) => item.glider,
            getColor: (item) => [
              item.color[0],
              item.color[1],
              item.color[2],
              item.isHero ? 145 : 90,
            ],
            getWidth: (item) => (item.isHero ? 1.5 : 1.0),
            widthUnits: "pixels",
          }),
          new ScatterplotLayer<DropAnchor>({
            id: "flight-glider-ground-discs",
            data: dropAnchors,
            getPosition: (item) => item.ground,
            getFillColor: [7, 13, 22, 128],
            getLineColor: (item) => [
              item.color[0],
              item.color[1],
              item.color[2],
              item.isHero ? 165 : 105,
            ],
            getLineWidth: 1.4,
            lineWidthUnits: "pixels",
            stroked: true,
            getRadius: (item) => item.radiusM,
            radiusUnits: "meters",
            radiusMinPixels: 4.5,
            radiusMaxPixels: 18,
          }),
        ]
      : [];

  const inHarness = (pose: PositionDatum) => inFpv && pose.flightId === followId;

  const labelled = declutter(
    livePositions
      .filter((pose) => !inHarness(pose))
      .sort(
        (first, second) =>
          Number(second.flightId === followId) - Number(first.flightId === followId),
      ),
    (pose) => pose.position,
    camera,
  );
  const pilotLabelBoxes: ScreenBox[] = [];
  for (const pose of labelled) {
    const at = camera.project([
      pose.position[0],
      pose.position[1],
      pose.position[2] + LABEL_ABOVE_GLIDER_M * pose.enlargement,
    ]);
    if (!at) continue;
    const isHero = pose.flightId === followId;
    pilotLabelBoxes.push({
      x: at[0],
      y: at[1] - (isHero ? 22 : 14),
      halfW: isHero ? 44 : 36,
      halfH: isHero ? 18 : 11,
    });
  }

  // 4. Multi-pilot 3D gaggle tethers.
  const tetherLayers: Layer[] = [];
  const tetherLabelBoxes: ScreenBox[] = [];
  const showTethers = livePositions.length >= 2 && (overlays.tethers || Boolean(cohesionRules));
  if (showTethers) {
    const tethers: TetherDatum[] = [];
    const pulse =
      typeof performance !== "undefined" ? 0.5 + 0.5 * Math.sin(performance.now() / 220) : 0.5;
    for (let first = 0; first < livePositions.length; first += 1) {
      for (let second = first + 1; second < livePositions.length; second += 1) {
        const a = livePositions[first];
        const b = livePositions[second];
        const distKm = haversineDistanceKm(
          { longitude: a.position[0], latitude: a.position[1] },
          { longitude: b.position[0], latitude: b.position[1] },
        );
        if (!cohesionRules && distKm > DEFAULT_TETHER_MAX_KM) continue;

        const involvesHero = a.flightId === followId || b.flightId === followId;
        let color: [number, number, number, number];
        let textColor: [number, number, number];
        let priority = involvesHero ? 1 : 0;
        if (cohesionRules) {
          if (distKm <= cohesionRules.warningKm) {
            color = [52, 211, 153, 220];
            textColor = [110, 231, 183];
          } else if (distKm <= cohesionRules.hardKm) {
            color = [251, 191, 36, Math.round(145 + pulse * 105)];
            textColor = [253, 224, 71];
            priority = 2;
          } else {
            color = [248, 113, 113, 235];
            textColor = [252, 165, 165];
            priority = 3;
          }
        } else if (distKm <= SAME_THERMAL_KM) {
          color = [52, 211, 153, 215];
          textColor = [110, 231, 183];
        } else {
          color = [56, 189, 248, 180];
          textColor = [186, 230, 253];
        }

        const distLabel = distKm < 1 ? `${Math.round(distKm * 1000)} m` : `${distKm.toFixed(2)} km`;
        const deltaM = Math.round(b.altitudeM - a.altitudeM);
        const deltaLabel = Math.abs(deltaM) < 5 ? "level" : `${deltaM > 0 ? "+" : ""}${deltaM} m`;
        tethers.push({
          source: a.position,
          target: b.position,
          midpoint: [
            (a.position[0] + b.position[0]) / 2,
            (a.position[1] + b.position[1]) / 2,
            (a.position[2] + b.position[2]) / 2 + 16 * relief,
          ],
          color,
          textColor,
          label: `${distLabel} · ${deltaLabel}`,
          distanceKm: distKm,
          priority,
        });
      }
    }

    if (tethers.length > 0) {
      tetherLayers.push(
        new LineLayer<TetherDatum>({
          id: "flight-gaggle-tethers",
          data: tethers,
          getSourcePosition: (item) => item.source,
          getTargetPosition: (item) => item.target,
          getColor: (item) => item.color,
          getWidth: cohesionRules ? 2.6 : 2.0,
          widthUnits: "pixels",
        }),
      );
      const visibleTetherLabels = declutterTetherLabels(tethers, camera, pilotLabelBoxes);
      for (const tether of visibleTetherLabels) {
        const at = camera.project(tether.midpoint);
        if (at) {
          tetherLabelBoxes.push({
            x: at[0],
            y: at[1],
            halfW: TETHER_LABEL_BOX_W_PX / 2,
            halfH: TETHER_LABEL_BOX_H_PX / 2,
          });
        }
      }
      if (visibleTetherLabels.length > 0) {
        tetherLayers.push(
          new TextLayer<TetherDatum>({
            id: "flight-gaggle-tether-labels",
            data: visibleTetherLabels,
            background: true,
            backgroundBorderRadius: 3,
            backgroundPadding: [4, 1],
            billboard: true,
            characterSet: TELEMETRY_CHARACTER_SET,
            fontWeight: 700,
            getAlignmentBaseline: "center",
            getBackgroundColor: [11, 16, 23, 200],
            getBorderColor: (item) => item.color,
            getBorderWidth: 1,
            getColor: (item) => item.textColor,
            getPosition: (item) => item.midpoint,
            getSize: 10.5,
            getText: (item) => item.label,
            getTextAnchor: "middle",
            parameters: { depthCompare: "always" },
            sizeUnits: "pixels",
          }),
        );
      }
    }
  }

  // 5. Glider 3D meshes with full yaw + bank + climb/glide pitch kinematics.
  const followPickedPilot = (picked: PositionDatum | undefined) => {
    if (picked) onFollowPilot(picked.flightId);
  };
  const orientation = (item: ScaledPose) =>
    gliderOrientation(item.headingDeg, item.bankDeg, item.pitchDeg);
  const pick = {
    onClick: (info: { object?: unknown }) =>
      followPickedPilot(info.object as PositionDatum | undefined),
    onHover: (info: { object?: unknown }) => onPilotHover(Boolean(info.object)),
    pickable: true,
  };
  const outside = livePositions.filter((pose) => !inHarness(pose));
  const gliderMesh = (
    id: string,
    data: ScaledPose[],
    mesh: ReturnType<typeof deckMesh>,
    props: Partial<ConstructorParameters<typeof SimpleMeshLayer<ScaledPose>>[0]> = {},
  ) =>
    new SimpleMeshLayer<ScaledPose>({
      id,
      data,
      getColor: [226, 228, 232],
      getOrientation: orientation,
      getPosition: (item) => item.position,
      getScale: (item) => [item.enlargement, item.enlargement, item.enlargement],
      mesh,
      ...props,
    });
  const geometry = gliderGeometry();
  const gliderLayers: Layer[] = [
    gliderMesh("flight-gliders-canopy", livePositions, geometry.canopy, {
      getColor: (item: ScaledPose) => item.color,
      material: CLOTH,
      ...pick,
    }),
    gliderMesh("flight-gliders-canopy-accent", livePositions, geometry.canopyAccent, {
      getColor: [240, 236, 226],
      material: CLOTH,
      ...pick,
    }),
    gliderMesh("flight-gliders-cockpit", livePositions, geometry.cockpitPod),
    gliderMesh("flight-gliders-pilot", outside, geometry.pilotBody),
    // Translucent lines blend with the wing behind them, so they draw after it.
    new LineLayer<LineDatum>({
      id: "flight-gliders-lines",
      data: gliderLineData(outside.filter((pose) => pose.enlargement <= LINES_MAX_ENLARGEMENT)),
      antialiasing: true,
      getColor: [36, 40, 48, 170],
      getSourcePosition: (line) => line.source,
      getTargetPosition: (line) => line.target,
      getWidth: 1.25,
      parameters: { depthWriteEnabled: false },
      widthUnits: "pixels",
    }),
    new PathLayer<CockpitLine>({
      id: "flight-gliders-cockpit-lines",
      data: cockpitLineData(livePositions.filter(inHarness)),
      getColor: (line) => line.color,
      getPath: (line) => line.path,
      getWidth: (line) => line.width,
      ...screenLine(camera.verticalFovDeg),
    }),
  ];

  const preview =
    previewMs !== null && followId && replay.pilots.some((pilot) => pilot.flightId === followId)
      ? replay.frameAt(followId, previewMs)
      : null;
  const previewMarker = new ScatterplotLayer<PilotFrameLike>({
    id: "flight-chart-preview",
    data: preview?.airborne
      ? [{ position: [preview.lngLat[0], preview.lngLat[1], preview.altitudeM * relief] }]
      : [],
    filled: false,
    getLineColor: [255, 255, 255, 240],
    getPosition: (item) => item.position,
    getRadius: 9,
    lineWidthUnits: "pixels",
    getLineWidth: 2.5,
    parameters: { depthCompare: "always" },
    radiusUnits: "pixels",
    stroked: true,
  });

  const thermalBeaconLayers: Layer[] = [];
  const thermalBeaconBoxes: ScreenBox[] = [];
  if (overlays.thermals && !inFpv && staticLayers.thermalBeacons.length > 0) {
    const reservedForThermals: [number, number][] = [];
    for (const pose of livePositions) {
      if (inHarness(pose)) continue;
      const gliderScreen = camera.project(pose.position);
      if (gliderScreen) reservedForThermals.push(gliderScreen);
      const labelScreen = camera.project([
        pose.position[0],
        pose.position[1],
        pose.position[2] + LABEL_ABOVE_GLIDER_M * pose.enlargement,
      ]);
      if (labelScreen) reservedForThermals.push([labelScreen[0], labelScreen[1] - 16]);
    }
    for (const box of tetherLabelBoxes) {
      reservedForThermals.push([box.x, box.y]);
    }
    const visibleBeacons = declutterThermalBeacons(
      staticLayers.thermalBeacons,
      camera,
      reservedForThermals,
    );
    for (const beacon of visibleBeacons) {
      const at = camera.project(beacon.position);
      if (at) {
        thermalBeaconBoxes.push({
          x: at[0],
          y: at[1] - THERMAL_BEACON_BOX_H_PX / 2,
          halfW: Math.max(THERMAL_BEACON_BOX_W_PX / 2, beacon.text.length * 3.8 + 10),
          halfH: THERMAL_BEACON_BOX_H_PX / 2,
        });
      }
    }
    if (visibleBeacons.length > 0) {
      thermalBeaconLayers.push(
        new TextLayer<ThermalBeaconDatum>({
          id: "flight-thermal-beacons",
          data: visibleBeacons,
          dataComparator: sameThermalBeacons,
          background: true,
          backgroundBorderRadius: 3,
          backgroundPadding: [4, 2],
          billboard: true,
          characterSet: TELEMETRY_CHARACTER_SET,
          fontWeight: 700,
          getAlignmentBaseline: "bottom",
          getBackgroundColor: [11, 16, 23, 215],
          getBorderColor: (item) => (item.strong ? [251, 191, 36, 210] : [52, 211, 153, 210]),
          getBorderWidth: 1,
          getColor: (item) => (item.strong ? [253, 224, 71] : [110, 231, 183]),
          getPosition: (item) => item.position,
          getSize: 10.5,
          getText: (item) => item.text,
          getTextAnchor: "middle",
          pickable: true,
          sizeUnits: "pixels",
          onClick: (info) => {
            const beacon = info.object as ThermalBeaconDatum | undefined;
            if (!beacon) return;
            onFollowPilot(beacon.flightId);
            onSeek(beacon.startMs);
          },
          onHover: (info) => onPilotHover(Boolean(info.object)),
        }),
      );
    }
  }

  const windChips: WindChip[] = livePositions.flatMap((pose) => {
    if (pose.flightId !== followId || inHarness(pose)) return [];
    const pilotAnalysis = analyses.get(pose.flightId);
    const wind = pilotAnalysis ? windBy(pilotAnalysis, timeMs) : null;
    return wind
      ? [
          {
            position: pose.position,
            screenDeg: wind.fromDeg + 180 - bearing,
            steady: wind.steady,
            text: wind.steady ? formatSpeed(wind.speedKmh) : "Variable",
          },
        ]
      : [];
  });
  const reservedForWind: ScreenBox[] = [
    ...pilotLabelBoxes,
    ...tetherLabelBoxes,
    ...thermalBeaconBoxes,
  ];
  const visibleWindChips = declutterWindChips(windChips, camera, reservedForWind);
  const windLayers: Layer[] = [];
  if (WIND_ARROW) {
    windLayers.push(
      new IconLayer<WindChip>({
        id: "flight-wind-arrows",
        data: visibleWindChips.filter((item) => item.steady),
        getAngle: (item) => -item.screenDeg,
        getIcon: () => "arrow",
        getPixelOffset: (item) => upwindOffset(item, 32),
        getPosition: (item) => item.position,
        getSize: 22,
        iconAtlas: WIND_ARROW.iconAtlas,
        iconMapping: WIND_ARROW.iconMapping,
        parameters: { depthCompare: "always" },
        sizeUnits: "pixels",
      }),
    );
  }
  windLayers.push(
    new TextLayer<WindChip>({
      id: "flight-wind-speeds",
      data: visibleWindChips,
      dataComparator: sameWindChips,
      background: true,
      backgroundPadding: [3, 1],
      characterSet: TELEMETRY_CHARACTER_SET,
      fontWeight: 700,
      getAlignmentBaseline: "center",
      getBackgroundColor: [16, 29, 48, 190],
      getColor: [255, 255, 255],
      getPixelOffset: (item) => (item.steady ? upwindOffset(item, 62) : VARIABLE_WIND_OFFSET),
      getPosition: (item) => item.position,
      getSize: 11,
      getText: (item) => item.text,
      getTextAnchor: "middle",
      parameters: { depthCompare: "always" },
      sizeUnits: "pixels",
    }),
  );

  const labels = new TextLayer<ScaledPose>({
    id: "flight-position-labels-3d",
    data: labelled,
    background: true,
    backgroundBorderRadius: 3,
    backgroundPadding: [4, 2],
    billboard: true,
    characterSet: "auto",
    fontWeight: 600,
    getAlignmentBaseline: "bottom",
    getBackgroundColor: (item) =>
      item.flightId === followId ? [16, 29, 48, 210] : [16, 29, 48, 135],
    getBorderColor: (item) => [...item.color, item.flightId === followId ? 235 : 0],
    getBorderWidth: 1,
    getColor: (item) => (item.flightId === followId ? [255, 255, 255] : [255, 255, 255, 215]),
    getPixelOffset: [0, -6],
    getPosition: (item) => [
      item.position[0],
      item.position[1],
      item.position[2] + LABEL_ABOVE_GLIDER_M * item.enlargement,
    ],
    getSize: (item) => (item.flightId === followId ? 12 : 10),
    getText: (item) => item.label,
    getTextAnchor: "middle",
    lineHeight: 1.15,
    pickable: true,
    sizeMinPixels: 10,
    sizeMaxPixels: 12,
    sizeUnits: "pixels",
    parameters: { depthCompare: "always" },
    onClick: (info) => followPickedPilot(info.object as PositionDatum | undefined),
  });

  const withVisibility = (layers: readonly Layer[] | undefined, visible: boolean): Layer[] =>
    (layers ?? []).map((layer) => layer.clone({ visible }) as Layer);

  const sitesVisible = overlays.sites && !inFpv;
  const airspaceProps = {
    visible: overlays.airspace,
    widthScale: screenLine(camera.verticalFovDeg).widthScale,
    // In the harness the pilot may be inside the volume under the pointer, and
    // lighting it up would wash out the whole view.
    ...(inFpv ? { autoHighlight: false } : {}),
  };
  const reservedForSites = [...pilotLabelBoxes, ...tetherLabelBoxes, ...thermalBeaconBoxes];
  const siteLayers = staticLayers.siteLayers.map((layer) => {
    const pins = sitePinsByLayer.get(layer);
    if (!pins) return layer.clone({ visible: sitesVisible }) as Layer;
    return layer.clone({
      data: sitesVisible ? declutterSiteLabels(pins, camera, reservedForSites) : [],
      visible: sitesVisible,
    }) as Layer;
  });

  return [
    ...staticLayers.airspaceLayers.map((layer) => layer.clone(airspaceProps) as Layer),
    ...withVisibility(staticLayers.reachContourLayers, Boolean(overlays.reachContours) && !inFpv),
    ...withVisibility(staticLayers.towRoadLayers, Boolean(overlays.towRoads) && !inFpv),
    ...withVisibility(staticLayers.plannedRouteLayers, Boolean(overlays.plannedRoute) && !inFpv),
    ...siteLayers,
    ...withVisibility(staticLayers.xcRouteLayers, overlays.xcRoute && !inFpv),
    ...curtainLayers,
    ...withVisibility(staticLayers.thermalLayers, overlays.thermals && !inFpv),
    ...thermalBeaconLayers,
    ...withVisibility(staticLayers.ghostLayers, !inFpv),
    ...ghostRace.layers,
    ...historyLayers,
    ...tipLayer,
    ...wakeLayers,
    ...dropLayers,
    ...tetherLayers,
    ...(staticLayers.pickLayer
      ? [staticLayers.pickLayer.clone({ pickable: !inFpv, visible: !inFpv }) as Layer]
      : []),
    ...gliderLayers,
    previewMarker,
    ...windLayers,
    labels,
  ];
}
