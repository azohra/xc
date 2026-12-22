import { degreesToRadians, normalizeDegrees } from "@azohra/meteo.core";
import type {
  AirspaceDayMode,
  AirspaceHoverInfo,
  AirspacePrism,
  AirspaceZoneCollection,
  RawAirspaceCollection,
} from "@azohra/xc.airspace";
import {
  DEFAULT_REPLAY_OVERLAYS,
  PILOT_PITCH_MAX_DEG,
  boundsWithin,
  cameraOverlayScale,
  cameraScaleForWheel,
  circlingAt,
  clamp,
  createCameraController,
  expandBounds,
  isTrackingCameraMode,
  sunPosition,
  type CameraController,
  type CameraPose,
  type CameraView,
  type CohesionRules,
  type FlightAnalysis,
  type FlightBounds,
  type GroundProfile,
  type PilotFrame,
  type PlannedRouteOverlay,
  type ReachContourOverlay,
  type Replay,
  type ReplayCameraMode,
  type ReplayClock,
  type ReplayOverlayOptions,
  type ReplaySite,
  type TowRoadOverlay,
  type TrackColorMode,
  type XcRouteOverlay,
} from "@azohra/xc.core";
import type { Layer } from "@deck.gl/core";
import type {
  GeoJSONSource,
  IControl,
  Map as MapLibreMap,
  RasterDEMSourceSpecification,
  SkySpecification,
  StyleSpecification,
} from "maplibre-gl";
import {
  applyDeckLayers,
  buildAirspaceLayers,
  buildGhostLayers,
  buildPickLayer,
  buildPlannedRouteLayers,
  buildReachContourLayers,
  buildReplayLayers,
  buildSiteLayers,
  buildThermalLayers,
  buildTowRoadLayers,
  buildTrackData,
  buildXcRouteLayers,
  gliderShadows,
  loadDeck,
  pilotPoses,
  scalePoses,
  type DeckBundle,
  type DeckOverlay,
  type ThermalBeaconDatum,
  type TrackDatum,
  type TrackPick,
} from "./deck.js";
import {
  applyMapPose,
  cameraViewMoved,
  computeSceneCamera,
  readMapPose,
  sameCameraPose,
} from "./map-camera.js";

const TERRAIN_SOURCE = "terrain-dem";
const RELIEF_SOURCE = "relief-dem";
const RELIEF_LAYER = "flight-relief";
const SHADOW_SOURCE = "glider-shadows";
const SHADOW_LAYER = "glider-shadows";

// Slabs that start above the 12,500 ft Class B floor sit over every VFR flight.
const AIRSPACE_MAX_FLOOR_M = 3_800;
const FREE_PITCH_DEG = 55;
const MAP_MAX_PITCH_DEG = 85;
// Close to the cockpit the camera needs more zoom than MapLibre's default 22;
// a clamped zoom would push it back out of the harness.
const PILOT_MAX_ZOOM = 25;
const CAMERA_SCALE_OUT = 1.15;
const CAMERA_SCALE_IN = 1 / 1.15;

const AWS_TERRARIUM_TILES = [
  "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png",
];

type GeoJsonFeatureCollection = Extract<
  Exclude<Parameters<GeoJSONSource["setData"]>[0], string>,
  { type: "FeatureCollection" }
>;

const EMPTY_FC: GeoJsonFeatureCollection = { type: "FeatureCollection", features: [] };

const MIDDAY_SKY: SkySpecification = {
  "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 10, 1, 12, 0],
  "fog-color": "#d6e4f0",
  "fog-ground-blend": 0.56,
  "horizon-color": "#e3edf7",
  "horizon-fog-blend": 0.5,
  "sky-color": "#73a7db",
  "sky-horizon-blend": 0.58,
};

export type ReplayTheme = "light" | "dark";

export type ReplayStyleOption = {
  id: string;
  label: string;
};

export type ReplayTerrainSourceSpec = {
  /** Cache key identifying this DEM source (e.g. "open-terrarium", "maptiler", "regional-lidar"). */
  id: string;
  source: RasterDEMSourceSpecification;
};

export type ReplayStyleProvider = {
  /** Ordered list of selectable basemap styles. */
  readonly styles: readonly ReplayStyleOption[];
  /** Default style id when none is provided. */
  readonly defaultStyleId: string;
  /** Resolves a MapLibre style URL or inline StyleSpecification for (styleId, theme). */
  resolveStyle(styleId: string, theme: ReplayTheme): string | StyleSpecification;
  /** Resolves the MapLibre raster-dem terrain source for the active bounds. */
  resolveTerrain(bounds: FlightBounds): ReplayTerrainSourceSpec;
};

export const OPEN_REPLAY_MAP_STYLES = [
  { id: "satellite", label: "Satellite" },
  { id: "terrain", label: "Terrain" },
  { id: "streets", label: "Streets" },
  { id: "positron", label: "Minimal" },
] as const satisfies readonly ReplayStyleOption[];

export type OpenReplayMapStyleId = (typeof OPEN_REPLAY_MAP_STYLES)[number]["id"];

export const MAPTILER_REPLAY_MAP_STYLES = [
  { id: "hybrid", label: "Satellite" },
  { id: "outdoor-v2", label: "Terrain" },
  { id: "topo-v2", label: "Topo" },
  { id: "streets-v2", label: "Streets" },
  { id: "winter-v2", label: "Winter" },
] as const satisfies readonly ReplayStyleOption[];

export type MaptilerReplayMapStyleId = (typeof MAPTILER_REPLAY_MAP_STYLES)[number]["id"];

function rasterBasemapStyle(
  id: string,
  tiles: string[],
  attribution: string,
  maxzoom: number,
  overlayTiles?: { id: string; tiles: string[]; attribution?: string },
): StyleSpecification {
  const sources: StyleSpecification["sources"] = {
    [id]: {
      type: "raster",
      tiles,
      tileSize: 256,
      maxzoom,
      attribution,
    },
  };
  const layers: StyleSpecification["layers"] = [
    {
      id: `${id}-layer`,
      type: "raster",
      source: id,
    },
  ];
  if (overlayTiles) {
    sources[overlayTiles.id] = {
      type: "raster",
      tiles: overlayTiles.tiles,
      tileSize: 256,
      maxzoom: 19,
      attribution: overlayTiles.attribution ?? "",
    };
    layers.push({
      id: `${overlayTiles.id}-layer`,
      type: "raster",
      source: overlayTiles.id,
    });
  }
  return { version: 8, sources, layers };
}

/**
 * Default zero-API-key style & DEM provider using AWS Elevation Tiles
 * (Mapzen Terrarium DEM), Esri World Imagery / Reference / Topo tiles, and
 * OpenFreeMap vector styles.
 */
export function createOpenStyleProvider(options?: {
  regionalTerrain?: {
    id: string;
    bounds: FlightBounds;
    source: RasterDEMSourceSpecification;
  };
}): ReplayStyleProvider {
  const defaultTerrain: ReplayTerrainSourceSpec = {
    id: "open-terrarium",
    source: {
      type: "raster-dem",
      tiles: AWS_TERRARIUM_TILES,
      encoding: "terrarium",
      tileSize: 256,
      maxzoom: 15,
      attribution: "Elevation tiles via Mapzen / AWS Open Data",
    },
  };

  return {
    styles: OPEN_REPLAY_MAP_STYLES,
    defaultStyleId: "satellite",
    resolveStyle(styleId, _theme) {
      switch (styleId) {
        case "terrain":
          return rasterBasemapStyle(
            "esri-topo",
            [
              "https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}",
            ],
            "Tiles (c) Esri",
            18,
          );
        case "streets":
          return "https://tiles.openfreemap.org/styles/liberty";
        case "positron":
          return "https://tiles.openfreemap.org/styles/positron";
        case "satellite":
        default:
          return rasterBasemapStyle(
            "esri-imagery",
            [
              "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
            ],
            "Tiles (c) Esri",
            18,
            {
              id: "esri-labels",
              tiles: [
                "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
              ],
              attribution: "Esri",
            },
          );
      }
    },
    resolveTerrain(bounds) {
      if (options?.regionalTerrain && boundsWithin(bounds, options.regionalTerrain.bounds)) {
        return {
          id: options.regionalTerrain.id,
          source: options.regionalTerrain.source,
        };
      }
      return defaultTerrain;
    },
  };
}

const DARK_MAPTILER_STYLES: Readonly<Record<string, string>> = {
  dataviz: "dataviz-v4-dark",
  "outdoor-v2": "outdoor-v2-dark",
  "streets-v2": "streets-v2-dark",
  "topo-v2": "topo-v2-dark",
  "winter-v2": "winter-v2-dark",
};

/**
 * MapTiler style & terrain provider with optional high-resolution regional DEM
 * override (e.g. local LiDAR Terrarium tiles).
 */
export function createMaptilerStyleProvider(options: {
  apiKey: string;
  regionalTerrain?: {
    id: string;
    bounds: FlightBounds;
    source: RasterDEMSourceSpecification;
  };
}): ReplayStyleProvider {
  const { apiKey, regionalTerrain } = options;
  return {
    styles: MAPTILER_REPLAY_MAP_STYLES,
    defaultStyleId: "hybrid",
    resolveStyle(styleId, theme) {
      const themed = theme === "dark" ? (DARK_MAPTILER_STYLES[styleId] ?? styleId) : styleId;
      return `https://api.maptiler.com/maps/${themed}/style.json?key=${apiKey}`;
    },
    resolveTerrain(bounds) {
      if (regionalTerrain && boundsWithin(bounds, regionalTerrain.bounds)) {
        return { id: regionalTerrain.id, source: regionalTerrain.source };
      }
      return {
        id: "maptiler-global",
        source: {
          type: "raster-dem",
          url: `https://api.maptiler.com/tiles/terrain-rgb-v2/tiles.json?key=${apiKey}`,
        },
      };
    },
  };
}

function lerpHexColor(lowHex: string, highHex: string, t: number): string {
  const ratio = clamp(t, 0, 1);
  const parse = (hex: string) => [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
  const a = parse(lowHex);
  const b = parse(highHex);
  const toHex = (value: number) => Math.round(value).toString(16).padStart(2, "0");
  return `#${toHex(a[0] + (b[0] - a[0]) * ratio)}${toHex(a[1] + (b[1] - a[1]) * ratio)}${toHex(a[2] + (b[2] - a[2]) * ratio)}`;
}

/** Smoothly shifts sky zenith, horizon, and haze from midday cobalt to golden-hour amber. */
function skyForSunElevation(elevationDeg: number): SkySpecification {
  const day = clamp((elevationDeg - 8) / 26, 0, 1);
  return {
    "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 10, 1, 12, 0],
    "fog-color": lerpHexColor("#d8b093", "#d6e4f0", day),
    "fog-ground-blend": 0.56 + (1 - day) * 0.14,
    "horizon-color": lerpHexColor("#f2be8c", "#e3edf7", day),
    "horizon-fog-blend": 0.5 + (1 - day) * 0.12,
    "sky-color": lerpHexColor("#3a5a85", "#73a7db", day),
    "sky-horizon-blend": 0.58 + (1 - day) * 0.14,
  };
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

let cachedWebGl2Support: boolean | null = null;

function supportsWebGl2(): boolean {
  if (cachedWebGl2Support !== null) return cachedWebGl2Support;
  if (typeof document === "undefined") return false;
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) {
      cachedWebGl2Support = false;
      return false;
    }
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    cachedWebGl2Support = true;
    return true;
  } catch {
    cachedWebGl2Support = false;
    return false;
  }
}

function collapseMapAttribution(container: HTMLElement) {
  const attrib = container.querySelector(".maplibregl-ctrl-attrib");
  if (!attrib) return;
  attrib.classList.remove("maplibregl-compact-show");
  attrib.removeAttribute("open");
}

function resolveOverlays(partial?: Partial<ReplayOverlayOptions>): ReplayOverlayOptions {
  return { ...DEFAULT_REPLAY_OVERLAYS, ...partial };
}

function pointerDistance(first: { x: number; y: number }, second: { x: number; y: number }) {
  return Math.hypot(first.x - second.x, first.y - second.y);
}

function sitesKey(sites: readonly ReplaySite[] | undefined): string {
  if (!sites || sites.length === 0) return "";
  return sites.map((site) => `${site.id}:${site.landingZones.length}`).join("|");
}

function groundProfilesKey(profiles: Map<string, GroundProfile> | undefined): string {
  if (!profiles || profiles.size === 0) return "";
  return [...profiles.entries()]
    .map(([id, profile]) => `${id}:${profile.timesMs.length}:${profile.timesMs[0] ?? 0}`)
    .sort()
    .join("|");
}

function replayTimingKey(replay: Replay): string {
  return `${replay.startMs}:${replay.pilots
    .map(({ flightId }) => `${flightId}@${replay.pathFor(flightId).timesMs[0] ?? 0}`)
    .join(",")}`;
}

export type ReplaySceneState = {
  activeBounds: FlightBounds | null;
  activeFlightId: string | null;
  analyses: Map<string, FlightAnalysis>;
  cameraMode: ReplayCameraMode;
  cameraResetToken: number;
  clock: ReplayClock | null;
  colorFor: (flightId: string) => string;
  fitBoundsToken?: number;
  followId: string | null;
  onFollowPilot: (flightId: string) => void;
  onSeek: (tMs: number) => void;
  previewMs?: number | null;
  replay: Replay | null;
  trackColorMode?: TrackColorMode;
  overlays?: Partial<ReplayOverlayOptions>;
  groundProfiles?: Map<string, GroundProfile>;
  sites?: readonly ReplaySite[];
  cohesionRules?: CohesionRules | null;
  xcRoute?: XcRouteOverlay | null;
  airspaceCollection?: AirspaceZoneCollection | RawAirspaceCollection | null;
  airspacePrisms?: AirspacePrism[];
  airspaceDayMode?: AirspaceDayMode;
  towRoads?: readonly TowRoadOverlay[];
  plannedRoute?: PlannedRouteOverlay | null;
  reachContours?: readonly ReachContourOverlay[];
  onHoverAirspace?: (info: AirspaceHoverInfo | null) => void;
  /** Pilot view only: called as the view turns, whenever any value has moved
   *  more than 0.15 degrees since the last call. */
  onCameraViewChange?: (view: CameraView) => void;
};

export type FlightReplaySceneOptions = {
  container: HTMLDivElement;
  initialBounds: FlightBounds;
  initialReplay: ReplaySceneState;
  styleProvider?: ReplayStyleProvider;
  styleId?: string;
  theme?: ReplayTheme;
  /** Optional getter for a bottom overlay dock (e.g. barograph/controls) whose height
   *  is subtracted from `fitBounds` padding so tracks stay clear of docked UI. */
  bottomOverlay?: () => HTMLElement | null;
  onStyleFailedChange?: (failed: boolean) => void;
  loadMapLibre?: () => Promise<typeof import("maplibre-gl")>;
};

type SceneStateHolder = {
  replay: ReplaySceneState;
};

/**
 * Owns a MapLibre 3D Terrain + interleaved deck.gl flight replay scene with
 * pluggable basemap/DEM providers, tracking camera controllers, airspace prisms,
 * ghost racing, planned routes, tow roads, reach contours, and ResizeObserver.
 */
export class FlightReplayScene {
  private readonly container: HTMLDivElement;
  private readonly initialBounds: FlightBounds;
  private readonly styleProvider: ReplayStyleProvider;
  private readonly bottomOverlay: () => HTMLElement | null;
  private readonly onStyleFailedChange: (failed: boolean) => void;
  private readonly maplibreLoader: () => Promise<typeof import("maplibre-gl")>;
  private styleId: string;
  private theme: ReplayTheme;

  private map: MapLibreMap | null = null;
  private deck: { bundle: DeckBundle; overlay: DeckOverlay } | null = null;
  private controller: CameraController | null = null;
  private styleReady = false;
  private disposed = false;
  private deckLoading = false;
  private demId = "";
  private currentRelief: 1 | 1.5 = 1;
  private fitted = false;
  private lastFitBoundsToken = 0;
  private deckOverlayScale = 1;
  private deckFovy: number | null = null;
  private defaultVerticalFov: number | null = null;
  private sunDirection: string | null = null;
  private cachedSun: {
    bucketMs: number;
    latBucket: number;
    lngBucket: number;
    sun: ReturnType<typeof sunPosition>;
  } | null = null;
  private hadShadows = false;
  private pendingRenderFrameId = 0;
  private pendingRenderTimeMs: number | null = null;
  private previewMs: number | null = null;
  private trackingDragging = false;
  private orbitAutoDrift = false;
  private wakeCameraLoop: (() => void) | null = null;
  private applyingCameraPose = false;

  // Surgically memoized deck.gl caches — never rebuilt per frame.
  private trackData = new Map<string, TrackDatum>();
  private allPicks: TrackPick[] = [];
  private pickLayer: Layer | null = null;
  private ghostLayers: Layer[] = [];
  private thermalBeacons: ThermalBeaconDatum[] = [];
  private thermalLayers: Layer[] = [];
  private airspaceLayers: Layer[] = [];
  private siteLayers: Layer[] = [];
  private xcRouteLayers: Layer[] = [];
  private towRoadLayers: Layer[] = [];
  private plannedRouteLayers: Layer[] = [];
  private reachContourLayers: Layer[] = [];
  private lastTrackBuildKey = "";
  private lastGroundProfilesKey = "";
  private lastThermalKey = "";
  private lastAirspaceKey = "";
  private lastSitesLayerKey = "";
  private lastXcRouteKey = "";
  private lastTowRoadsKey = "";
  private lastPlannedRouteKey = "";
  private lastReachContoursKey = "";

  private state: SceneStateHolder;
  private activeCameraMode: ReplayCameraMode;
  private activeClock: ReplayClock | null = null;
  private clockUnsubscribe: (() => void) | null = null;
  private moveCleanup: (() => void) | null = null;
  private gestureCleanup: (() => void) | null = null;
  private cameraLoopCleanup: (() => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private lastSize = { width: 0, height: 0 };
  private resizeFrameId = 0;
  private resizeTimeoutId = 0;

  constructor(options: FlightReplaySceneOptions) {
    this.container = options.container;
    this.initialBounds = options.initialBounds;
    this.styleProvider = options.styleProvider ?? createOpenStyleProvider();
    this.bottomOverlay = options.bottomOverlay ?? (() => null);
    this.styleId = options.styleId ?? this.styleProvider.defaultStyleId;
    this.theme = options.theme ?? "light";
    this.onStyleFailedChange = options.onStyleFailedChange ?? (() => {});
    this.maplibreLoader = options.loadMapLibre ?? (() => import("maplibre-gl"));
    this.state = { replay: options.initialReplay };
    this.activeCameraMode = options.initialReplay.cameraMode;
    this.previewMs = options.initialReplay.previewMs ?? null;
    this.lastFitBoundsToken = options.initialReplay.fitBoundsToken ?? 0;
    this.currentRelief = resolveOverlays(options.initialReplay.overlays).relief;
    this.demId = this.styleProvider.resolveTerrain(this.initialBounds).id;
    this.start();
  }

  private start() {
    if (!supportsWebGl2()) {
      this.onStyleFailedChange(true);
      return;
    }
    this.maplibreLoader()
      .then((maplibregl) => {
        if (this.disposed) return;
        const map = new maplibregl.Map({
          attributionControl: false,
          bounds: [
            [this.initialBounds[0], this.initialBounds[1]],
            [this.initialBounds[2], this.initialBounds[3]],
          ],
          container: this.container,
          cooperativeGestures: false,
          fitBoundsOptions: {
            padding: this.replayFitPadding(),
          },
          maxPitch: MAP_MAX_PITCH_DEG,
          pitch: this.state.replay.cameraMode === "top" ? 0 : FREE_PITCH_DEG,
          style: this.styleProvider.resolveStyle(this.styleId, this.theme),
        });
        map.addControl(new maplibregl.AttributionControl({ compact: true }), "top-left");
        const containerEl = map.getContainer();
        collapseMapAttribution(containerEl);
        map.on("style.load", () => collapseMapAttribution(containerEl));
        void map.once("idle", () => collapseMapAttribution(containerEl));
        map.on("resize", () => collapseMapAttribution(containerEl));

        this.map = map;
        this.defaultVerticalFov = map.getVerticalFieldOfView();
        this.attachResizeObserver();
        let styleLoadedOnce = false;
        map.on("error", () => {
          if (!styleLoadedOnce) this.onStyleFailedChange(true);
        });
        map.on("style.load", () => {
          if (this.disposed) return;
          styleLoadedOnce = true;
          this.styleReady = true;
          this.onStyleFailedChange(false);
          const terrain = this.styleProvider.resolveTerrain(this.activeDemBounds());
          this.demId = terrain.id;
          map.addSource(TERRAIN_SOURCE, terrain.source);
          map.addSource(RELIEF_SOURCE, terrain.source);
          this.onStyleLoaded();
        });
      })
      .catch((cause: unknown) => {
        console.error("Flight map failed to start", cause);
        if (!this.disposed) this.onStyleFailedChange(true);
      });
  }

  sync(nextReplay: ReplaySceneState) {
    const previous = this.state;
    const next: SceneStateHolder = { replay: nextReplay };
    this.state = next;
    if (!this.map || !this.styleReady) {
      this.activeCameraMode = nextReplay.cameraMode;
      this.currentRelief = resolveOverlays(nextReplay.overlays).relief;
      return;
    }

    const flightSwitched = previous.replay.activeFlightId !== nextReplay.activeFlightId;
    const nextOverlays = resolveOverlays(nextReplay.overlays);
    const prevOverlays = resolveOverlays(previous.replay.overlays);
    const reliefChanged = this.applyReliefIfNeeded(nextOverlays.relief);

    if (flightSwitched) {
      this.teardownReplaySession();
      this.map.getCanvas().style.cursor = "";
      this.activeCameraMode = nextReplay.cameraMode;
      this.previewMs = nextReplay.previewMs ?? null;
      const targetBounds = nextReplay.replay?.bounds() ?? nextReplay.activeBounds;
      if (targetBounds) {
        this.updateTerrainDemIfNeeded(targetBounds);
        this.flyToBounds(
          targetBounds,
          nextReplay.cameraMode === "top" ? 0 : FREE_PITCH_DEG,
          this.replayFitPadding(),
          true,
        );
      }
      if (nextReplay.replay) {
        this.fitted = true;
        this.lastFitBoundsToken = nextReplay.fitBoundsToken ?? 0;
        this.ensureDeck();
      }
      this.attachMoveListener();
      this.configureGestures();
      this.configureCameraLoop();
      this.resubscribeClock();
      const tMs = this.currentTimeMs();
      if (tMs !== undefined) {
        this.lightScene(tMs);
        this.renderFrame(tMs);
      }
      return;
    }

    const prevR = previous.replay;
    const nextR = nextReplay;
    const replayChanged = prevR.replay !== nextR.replay;
    const followChanged = prevR.followId !== nextR.followId;
    const clockChanged = prevR.clock !== nextR.clock;
    const modeChanged = this.activeCameraMode !== nextR.cameraMode;
    let previewChanged = false;
    if (nextR.previewMs !== undefined && nextR.previewMs !== this.previewMs) {
      this.previewMs = nextR.previewMs;
      previewChanged = true;
    }
    const resetChanged = prevR.cameraResetToken !== nextR.cameraResetToken;
    const fitToken = nextR.fitBoundsToken ?? 0;
    const fitRequested = fitToken !== this.lastFitBoundsToken;
    const colorModeChanged =
      (prevR.trackColorMode ?? "performance") !== (nextR.trackColorMode ?? "performance");
    const analysesChanged = prevR.analyses !== nextR.analyses;
    const nextGroundKey = groundProfilesKey(nextR.groundProfiles);
    const groundChanged = nextGroundKey !== this.lastGroundProfilesKey;
    const overlaysChanged =
      prevOverlays.curtain !== nextOverlays.curtain ||
      prevOverlays.thermals !== nextOverlays.thermals ||
      prevOverlays.airspace !== nextOverlays.airspace ||
      prevOverlays.airspaceCeiling !== nextOverlays.airspaceCeiling ||
      prevOverlays.sites !== nextOverlays.sites ||
      prevOverlays.tethers !== nextOverlays.tethers ||
      prevOverlays.xcRoute !== nextOverlays.xcRoute ||
      prevOverlays.ghosts !== nextOverlays.ghosts ||
      prevOverlays.towRoads !== nextOverlays.towRoads ||
      prevOverlays.plannedRoute !== nextOverlays.plannedRoute ||
      prevOverlays.reachContours !== nextOverlays.reachContours ||
      reliefChanged;
    const sitesChanged = sitesKey(prevR.sites) !== sitesKey(nextR.sites);
    const xcRouteChanged = prevR.xcRoute !== nextR.xcRoute;
    const airspaceChanged =
      prevR.airspaceCollection !== nextR.airspaceCollection ||
      prevR.airspacePrisms !== nextR.airspacePrisms ||
      prevR.airspaceDayMode !== nextR.airspaceDayMode;
    const routeOverlaysChanged =
      prevR.towRoads !== nextR.towRoads ||
      prevR.plannedRoute !== nextR.plannedRoute ||
      prevR.reachContours !== nextR.reachContours;
    const cohesionChanged =
      prevR.cohesionRules?.warningKm !== nextR.cohesionRules?.warningKm ||
      prevR.cohesionRules?.hardKm !== nextR.cohesionRules?.hardKm;

    if (prevOverlays.airspace && !nextOverlays.airspace) {
      nextR.onHoverAirspace?.(null);
    }

    if (replayChanged) {
      if (nextR.replay) this.updateTerrainDemIfNeeded(nextR.replay.bounds());
      this.fitReplayBounds(fitRequested);
      this.ensureDeck();
    } else {
      if (fitRequested) {
        this.fitReplayBounds(true);
      }
      if (this.deck && nextR.replay) {
        if (colorModeChanged || analysesChanged || groundChanged || reliefChanged) {
          this.rebuildTrackData();
        }
        if (followChanged || reliefChanged) {
          this.rebuildGhostLayers();
        }
        if (
          analysesChanged ||
          followChanged ||
          overlaysChanged ||
          sitesChanged ||
          xcRouteChanged ||
          airspaceChanged ||
          routeOverlaysChanged
        ) {
          this.rebuildStaticOverlays();
        }
      }
    }

    if (modeChanged) {
      const previousMode = this.activeCameraMode;
      const preStopPose = readMapPose(this.map);
      this.activeCameraMode = nextR.cameraMode;
      this.stopCameraLoop();
      if (!isTrackingCameraMode(nextR.cameraMode) && this.deckOverlayScale !== 1) {
        this.deckOverlayScale = 1;
        this.rebuildGhostLayers();
      }
      this.configureGestures();
      if (isTrackingCameraMode(nextR.cameraMode)) {
        this.configureCameraLoop();
      } else {
        this.transitionCameraMode(previousMode, nextR.cameraMode, preStopPose);
      }
    }

    if (clockChanged || replayChanged || followChanged || modeChanged) {
      this.resubscribeClock();
    }

    if ((resetChanged || followChanged) && !modeChanged) {
      this.resetCameraController();
      if (followChanged && !isTrackingCameraMode(this.activeCameraMode) && !fitRequested) {
        this.panToFollowedIfOffscreen();
      }
    }

    if (reliefChanged || replayChanged || clockChanged || followChanged) {
      this.wakeCameraLoop?.();
    }

    if (
      previewChanged ||
      followChanged ||
      modeChanged ||
      analysesChanged ||
      colorModeChanged ||
      groundChanged ||
      overlaysChanged ||
      sitesChanged ||
      xcRouteChanged ||
      airspaceChanged ||
      routeOverlaysChanged ||
      cohesionChanged
    ) {
      const tMs = this.currentTimeMs();
      if (tMs !== undefined) this.scheduleRenderFrame(tMs);
    }
  }

  setPreviewMs(tMs: number | null) {
    if (this.previewMs === tMs) return;
    this.previewMs = tMs;
    if (!this.map || !this.styleReady) return;
    const currentMs = this.currentTimeMs();
    if (currentMs !== undefined) this.scheduleRenderFrame(currentMs);
  }

  setStyle(next: string) {
    this.styleId = next;
    if (!this.map) return;
    this.styleReady = false;
    this.cancelScheduledRender();
    this.stopCameraLoop();
    this.detachGestures();
    this.detachMoveListener();
    this.unsubscribeClock();
    this.map.setStyle(this.styleProvider.resolveStyle(next, this.theme), {
      diff: false,
    });
  }

  setTheme(next: ReplayTheme) {
    const prevResolved = this.styleProvider.resolveStyle(this.styleId, this.theme);
    this.theme = next;
    const nextResolved = this.styleProvider.resolveStyle(this.styleId, next);
    if (!this.map) return;
    if (typeof prevResolved === "string" && prevResolved === nextResolved) return;
    this.setStyle(this.styleId);
  }

  zoomBy(zoomIn: boolean) {
    if (this.controller?.scale) {
      this.controller.scale(zoomIn ? CAMERA_SCALE_IN : CAMERA_SCALE_OUT);
      this.wakeCameraLoop?.();
    } else if (zoomIn) {
      this.map?.zoomIn();
    } else {
      this.map?.zoomOut();
    }
  }

  /** Eases the pilot's head back to straight ahead in Pilot view. */
  recenterLook() {
    this.controller?.recenter?.();
    this.wakeCameraLoop?.();
  }

  fitCurrentView() {
    if (!this.map || !this.styleReady) return;
    if (this.controller) {
      this.resetCameraController();
      return;
    }
    const bounds = this.state.replay.replay?.bounds() ?? this.state.replay.activeBounds;
    const pitch = this.state.replay.cameraMode === "top" ? 0 : FREE_PITCH_DEG;
    if (bounds) this.flyToBounds(bounds, pitch, this.replayFitPadding(), true);
  }

  resize() {
    cancelAnimationFrame(this.resizeFrameId);
    window.clearTimeout(this.resizeTimeoutId);
    this.resizeFrameId = requestAnimationFrame(() => {
      this.map?.resize();
    });
    this.resizeTimeoutId = window.setTimeout(() => {
      this.map?.resize();
    }, 220);
  }

  dispose() {
    this.disposed = true;
    this.styleReady = false;
    this.cancelScheduledRender();
    cancelAnimationFrame(this.resizeFrameId);
    window.clearTimeout(this.resizeTimeoutId);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.unsubscribeClock();
    this.detachMoveListener();
    this.stopCameraLoop();
    this.detachGestures();
    this.deck = null;
    this.defaultVerticalFov = null;
    this.map?.remove();
    this.map = null;
  }

  private applyReliefIfNeeded(nextRelief: 1 | 1.5): boolean {
    if (this.currentRelief === nextRelief) return false;
    this.currentRelief = nextRelief;
    if (this.map && this.styleReady && this.map.getSource(TERRAIN_SOURCE)) {
      this.map.setTerrain({ source: TERRAIN_SOURCE, exaggeration: nextRelief });
    }
    return true;
  }

  private activeDemBounds(): FlightBounds {
    return (
      this.state.replay.replay?.bounds() ?? this.state.replay.activeBounds ?? this.initialBounds
    );
  }

  private teardownReplaySession() {
    this.cancelScheduledRender();
    this.stopCameraLoop();
    this.detachGestures();
    this.detachMoveListener();
    this.unsubscribeClock();
    this.fitted = false;
    this.previewMs = null;
    this.lastFitBoundsToken = this.state.replay.fitBoundsToken ?? 0;
    this.deckOverlayScale = 1;
    this.trackData.clear();
    this.allPicks = [];
    this.pickLayer = null;
    this.ghostLayers = [];
    this.thermalBeacons = [];
    this.thermalLayers = [];
    this.airspaceLayers = [];
    this.siteLayers = [];
    this.xcRouteLayers = [];
    this.towRoadLayers = [];
    this.plannedRouteLayers = [];
    this.reachContourLayers = [];
    this.lastTrackBuildKey = "";
    this.lastGroundProfilesKey = "";
    this.lastThermalKey = "";
    this.lastAirspaceKey = "";
    this.lastSitesLayerKey = "";
    this.lastXcRouteKey = "";
    this.lastTowRoadsKey = "";
    this.lastPlannedRouteKey = "";
    this.lastReachContoursKey = "";
    this.sunDirection = null;
    this.cachedSun = null;
    this.hadShadows = false;
    this.state.replay.onHoverAirspace?.(null);
    this.deck?.overlay.setProps({ layers: [] });
    const shadowSource = this.map?.getSource(SHADOW_SOURCE) as GeoJSONSource | undefined;
    if (shadowSource) void shadowSource.setData(EMPTY_FC);
  }

  private onStyleLoaded() {
    this.setupTerrainAndShadows();
    this.fitReplayBounds();
    this.ensureDeck();
    this.attachMoveListener();
    this.configureGestures();
    this.configureCameraLoop();
    this.resubscribeClock();
    const tMs = this.currentTimeMs();
    if (tMs !== undefined) {
      this.lightScene(tMs);
      this.renderFrame(tMs);
    }
    this.map?.once("idle", () => {
      if (this.disposed || !this.deck) return;
      if (!this.state.replay.groundProfiles?.size) {
        this.lastTrackBuildKey = "";
        this.rebuildTrackData();
      }
      this.lastSitesLayerKey = "";
      this.lastXcRouteKey = "";
      this.lastTowRoadsKey = "";
      this.lastPlannedRouteKey = "";
      this.rebuildStaticOverlays();
      const idleMs = this.currentTimeMs();
      if (idleMs !== undefined) this.scheduleRenderFrame(idleMs);
    });
  }

  private updateTerrainDemIfNeeded(bounds: FlightBounds) {
    const map = this.map;
    if (!map || !this.styleReady) return;
    const terrain = this.styleProvider.resolveTerrain(bounds);
    if (this.demId === terrain.id) return;
    this.demId = terrain.id;
    map.setTerrain(null);
    if (map.getLayer(RELIEF_LAYER)) map.removeLayer(RELIEF_LAYER);
    if (map.getSource(TERRAIN_SOURCE)) map.removeSource(TERRAIN_SOURCE);
    if (map.getSource(RELIEF_SOURCE)) map.removeSource(RELIEF_SOURCE);
    map.addSource(TERRAIN_SOURCE, terrain.source);
    map.addSource(RELIEF_SOURCE, terrain.source);
    this.setupTerrainAndShadows();
    const tMs = this.currentTimeMs();
    if (tMs !== undefined) {
      this.lightScene(tMs);
    }
  }

  private currentTimeMs() {
    return this.state.replay.clock?.timeMs ?? this.state.replay.replay?.startMs;
  }

  private setupTerrainAndShadows() {
    const map = this.map;
    if (!map) return;
    for (const layer of map.getStyle().layers) {
      if (layer.type === "hillshade" && layer.id !== RELIEF_LAYER) {
        map.setLayoutProperty(layer.id, "visibility", "none");
      }
    }
    map.setTerrain({ source: TERRAIN_SOURCE, exaggeration: this.currentRelief });
    map.setSky(MIDDAY_SKY);
    const firstSymbol = map.getStyle().layers.find((layer) => layer.type === "symbol")?.id;
    if (!map.getLayer(RELIEF_LAYER)) {
      map.addLayer(
        {
          id: RELIEF_LAYER,
          type: "hillshade",
          source: RELIEF_SOURCE,
          paint: {
            "hillshade-accent-color": "#3b3a36",
            "hillshade-exaggeration": 0.55,
            "hillshade-highlight-color": "#fff6e0",
            "hillshade-illumination-anchor": "map",
            "hillshade-shadow-color": "#1d2733",
          },
        },
        firstSymbol,
      );
      this.sunDirection = null;
    }
    if (!map.getSource(SHADOW_SOURCE)) {
      map.addSource(SHADOW_SOURCE, {
        data: EMPTY_FC,
        type: "geojson",
      });
      this.hadShadows = false;
    }
    if (!map.getLayer(SHADOW_LAYER)) {
      map.addLayer(
        {
          id: SHADOW_LAYER,
          paint: { "fill-antialias": true, "fill-color": "#070d16", "fill-opacity": 0.5 },
          source: SHADOW_SOURCE,
          type: "fill",
        },
        firstSymbol,
      );
    }
  }

  private attachResizeObserver() {
    if (typeof ResizeObserver === "undefined") return;
    this.lastSize = { width: this.container.clientWidth, height: this.container.clientHeight };
    const observer = new ResizeObserver(([entry]) => {
      if (!entry || this.disposed) return;
      const width = Math.round(entry.contentRect.width);
      const height = Math.round(entry.contentRect.height);
      const nowVisible = width > 0 && height > 0;
      if (width === this.lastSize.width && height === this.lastSize.height) return;
      this.lastSize = { width, height };
      if (!nowVisible) return;
      this.resize();
    });
    observer.observe(this.container);
    this.resizeObserver = observer;
  }

  private clampedPadding(desired: { top: number; right: number; bottom: number; left: number }) {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (width <= 0 || height <= 0) return { top: 24, right: 24, bottom: 24, left: 24 };
    const maxV = Math.max(12, Math.floor((height - 48) / 2));
    const maxH = Math.max(12, Math.floor((width - 48) / 2));
    return {
      top: Math.min(desired.top, maxV),
      bottom: Math.min(desired.bottom, height - Math.min(desired.top, maxV) - 48),
      left: Math.min(desired.left, maxH),
      right: Math.min(desired.right, maxH),
    };
  }

  private bottomOverlayPx(): number | null {
    const overlay = this.bottomOverlay();
    if (!overlay) return null;
    const overlayRect = overlay.getBoundingClientRect();
    if (overlayRect.height <= 0) return null;
    const containerBottom = this.container.getBoundingClientRect().bottom;
    return Math.max(0, Math.round(containerBottom - overlayRect.top));
  }

  private replayFitPadding() {
    const compact = this.container.clientWidth > 0 && this.container.clientWidth <= 650;
    const edge = compact ? 24 : 56;
    const measuredBottom = this.bottomOverlayPx();
    return this.clampedPadding({
      top: compact ? 64 : 56,
      right: edge,
      bottom: measuredBottom !== null ? measuredBottom + edge : compact ? 215 : 230,
      left: edge,
    });
  }

  private flyToBounds(
    bounds: FlightBounds,
    pitch: number,
    padding: { top: number; right: number; bottom: number; left: number },
    animate: boolean,
  ) {
    const map = this.map;
    if (!map || !this.styleReady) return;
    if (this.container.clientWidth === 0 || this.container.clientHeight === 0) return;
    map.fitBounds(
      [
        [bounds[0], bounds[1]],
        [bounds[2], bounds[3]],
      ],
      {
        bearing: 0,
        duration: animate && !prefersReducedMotion() ? 650 : 0,
        maxZoom: 13.8,
        padding,
        pitch,
      },
    );
  }

  private fitReplayBounds(force = false) {
    const map = this.map;
    const replay = this.state.replay.replay;
    if (!map || !this.styleReady || !replay) return;
    const fitToken = this.state.replay.fitBoundsToken ?? 0;
    if (!this.fitted || (force && !isTrackingCameraMode(this.state.replay.cameraMode))) {
      const bounds = replay.bounds();
      const pitch = this.state.replay.cameraMode === "top" ? 0 : FREE_PITCH_DEG;
      this.flyToBounds(bounds, pitch, this.replayFitPadding(), this.fitted);
      this.fitted = true;
    }
    this.lastFitBoundsToken = fitToken;
  }

  private panToFollowedIfOffscreen() {
    const map = this.map;
    if (!map || !this.styleReady) return;
    const frame = this.scaledFollowedFrame();
    if (!frame) return;
    if (map.getBounds().contains(frame.lngLat)) return;
    map.easeTo({
      center: frame.lngLat,
      duration: prefersReducedMotion() ? 0 : 420,
    });
  }

  private ensureDeck() {
    const replay = this.state.replay.replay;
    if (!this.map || !this.styleReady || !replay) return;
    if (this.deck) {
      this.rebuildAllDeckStatics();
      const tMs = this.currentTimeMs();
      if (tMs !== undefined) {
        this.renderFrame(tMs);
        this.lightScene(tMs);
      }
      return;
    }
    if (this.deckLoading) return;
    this.deckLoading = true;
    loadDeck()
      .then((bundle) => {
        this.deckLoading = false;
        if (this.disposed || !this.map) return;
        const overlay = new bundle.MapLibreOverlay({ interleaved: true });
        this.map.addControl(overlay as unknown as IControl);
        this.deck = { bundle, overlay };
        this.deckFovy = null;
        if (!this.state.replay.replay) {
          overlay.setProps({ layers: [] });
          return;
        }
        this.rebuildAllDeckStatics();
        const tMs = this.currentTimeMs();
        if (tMs !== undefined) {
          this.renderFrame(tMs);
          this.lightScene(tMs);
        }
      })
      .catch((cause: unknown) => {
        this.deckLoading = false;
        console.error("deck.gl failed to load", cause);
        if (!this.disposed) this.onStyleFailedChange(true);
      });
  }

  private setCanvasCursor = (hovering: boolean) => {
    const canvas = this.map?.getCanvas();
    if (canvas) canvas.style.cursor = hovering ? "pointer" : "";
  };

  private rawGroundAt = (lngLat: [number, number]): number | null => {
    const elevation = this.map?.queryTerrainElevation(lngLat) ?? null;
    return elevation !== null ? elevation / this.currentRelief : null;
  };

  private scaledGroundZAt = (lngLat: [number, number]): number | null => {
    return this.map?.queryTerrainElevation(lngLat) ?? null;
  };

  private rebuildAllDeckStatics() {
    this.rebuildTrackData();
    this.rebuildGhostLayers();
    this.rebuildStaticOverlays();
  }

  private rebuildTrackData() {
    const deck = this.deck;
    const replayState = this.state.replay;
    const replay = replayState.replay;
    if (!deck || !replay) return;

    const trackColorMode = replayState.trackColorMode ?? "performance";
    const gpKey = groundProfilesKey(replayState.groundProfiles);
    const timingKey = replayTimingKey(replay);
    const key = `${timingKey}|${trackColorMode}|${gpKey}|${this.currentRelief}|${replayState.analyses.size}`;
    this.lastGroundProfilesKey = gpKey;
    if (key === this.lastTrackBuildKey && this.trackData.size > 0) return;
    this.lastTrackBuildKey = key;

    const built = buildTrackData({
      analyses: replayState.analyses,
      colorFor: replayState.colorFor,
      fallbackGroundAt: this.rawGroundAt,
      groundProfiles: replayState.groundProfiles,
      relief: this.currentRelief,
      replay,
      trackColorMode,
    });
    this.trackData = built.byId;
    this.allPicks = built.allPicks;
    this.pickLayer = buildPickLayer({
      allPicks: this.allPicks,
      bundle: deck.bundle,
      onFollowPilot: (id) => this.state.replay.onFollowPilot(id),
      onPilotHover: this.setCanvasCursor,
      onSeek: (tMs) => this.state.replay.onSeek(tMs),
      replayStartMs: replay.startMs,
    });
    this.rebuildGhostLayers();
  }

  private rebuildGhostLayers() {
    if (!this.deck || !this.state.replay.replay) return;
    this.ghostLayers = buildGhostLayers({
      bundle: this.deck.bundle,
      followId: this.state.replay.followId,
      overlayScale: this.deckOverlayScale,
      trackData: this.trackData,
    });
  }

  private rebuildStaticOverlays() {
    const deck = this.deck;
    const replayState = this.state.replay;
    const replay = replayState.replay;
    if (!deck || !replay) return;
    const overlays = resolveOverlays(replayState.overlays);

    const thermalKey = overlays.thermals
      ? `${replayTimingKey(replay)}|${replayState.followId ?? ""}|${replayState.analyses.size}|${this.currentRelief}`
      : "off";
    if (thermalKey !== this.lastThermalKey) {
      this.lastThermalKey = thermalKey;
      if (overlays.thermals) {
        const thermalResult = buildThermalLayers({
          analyses: replayState.analyses,
          bundle: deck.bundle,
          followId: replayState.followId,
          relief: this.currentRelief,
          replay,
        });
        this.thermalLayers = thermalResult.layers;
        this.thermalBeacons = thermalResult.beacons;
      } else {
        this.thermalLayers = [];
        this.thermalBeacons = [];
      }
    }

    const airspaceKey =
      overlays.airspace && (replayState.airspacePrisms?.length || replayState.airspaceCollection)
        ? `on|${replayState.airspaceDayMode ?? "weekday"}|${Boolean(overlays.airspaceCeiling)}|${replayState.airspacePrisms?.length ?? 0}|${replayState.airspaceCollection?.features?.length ?? 0}|${this.currentRelief}`
        : "off";
    if (airspaceKey !== this.lastAirspaceKey) {
      this.lastAirspaceKey = airspaceKey;
      this.airspaceLayers =
        airspaceKey === "off"
          ? []
          : buildAirspaceLayers({
              bounds: expandBounds(this.activeDemBounds(), 0.5),
              bundle: deck.bundle,
              collection: replayState.airspaceCollection,
              dayMode: replayState.airspaceDayMode ?? "weekday",
              maxFloorM: AIRSPACE_MAX_FLOOR_M,
              onHoverAirspace: (info) => this.state.replay.onHoverAirspace?.(info),
              prisms: replayState.airspacePrisms,
              relief: this.currentRelief,
              showCeilingSheet: Boolean(overlays.airspaceCeiling),
            });
    }

    const siteKey =
      overlays.sites && replayState.sites?.length
        ? `${sitesKey(replayState.sites)}|${this.currentRelief}`
        : "off";
    if (siteKey !== this.lastSitesLayerKey) {
      this.lastSitesLayerKey = siteKey;
      this.siteLayers =
        overlays.sites && replayState.sites?.length
          ? buildSiteLayers({
              bundle: deck.bundle,
              groundZAt: this.scaledGroundZAt,
              relief: this.currentRelief,
              sites: replayState.sites,
            })
          : [];
    }

    const xcKey =
      overlays.xcRoute && replayState.xcRoute
        ? `${replayState.xcRoute.flightId}:${replayState.xcRoute.legs.length}|${this.currentRelief}`
        : "off";
    if (xcKey !== this.lastXcRouteKey) {
      this.lastXcRouteKey = xcKey;
      this.xcRouteLayers =
        overlays.xcRoute && replayState.xcRoute
          ? buildXcRouteLayers({
              bundle: deck.bundle,
              camera: computeSceneCamera(this.map),
              groundZAt: this.scaledGroundZAt,
              relief: this.currentRelief,
              xcRoute: replayState.xcRoute,
            })
          : [];
    }

    const towKey =
      overlays.towRoads && replayState.towRoads?.length
        ? `${replayState.towRoads.map((r) => r.id).join(",")}|${this.currentRelief}`
        : "off";
    if (towKey !== this.lastTowRoadsKey) {
      this.lastTowRoadsKey = towKey;
      this.towRoadLayers =
        overlays.towRoads && replayState.towRoads?.length
          ? buildTowRoadLayers({
              bundle: deck.bundle,
              groundZAt: this.scaledGroundZAt,
              relief: this.currentRelief,
              towRoads: replayState.towRoads,
            })
          : [];
    }

    const plannedKey =
      overlays.plannedRoute && replayState.plannedRoute
        ? `${replayState.plannedRoute.id ?? replayState.plannedRoute.name}:${replayState.plannedRoute.path.length}|${this.currentRelief}`
        : "off";
    if (plannedKey !== this.lastPlannedRouteKey) {
      this.lastPlannedRouteKey = plannedKey;
      this.plannedRouteLayers =
        overlays.plannedRoute && replayState.plannedRoute
          ? buildPlannedRouteLayers({
              bundle: deck.bundle,
              groundZAt: this.scaledGroundZAt,
              plannedRoute: replayState.plannedRoute,
              relief: this.currentRelief,
            })
          : [];
    }

    const reachKey =
      overlays.reachContours && replayState.reachContours?.length
        ? `${replayState.reachContours.map((c) => c.id).join(",")}|${this.currentRelief}`
        : "off";
    if (reachKey !== this.lastReachContoursKey) {
      this.lastReachContoursKey = reachKey;
      this.reachContourLayers =
        overlays.reachContours && replayState.reachContours?.length
          ? buildReachContourLayers({
              bundle: deck.bundle,
              reachContours: replayState.reachContours,
              relief: this.currentRelief,
            })
          : [];
    }
  }

  private cancelScheduledRender() {
    if (this.pendingRenderFrameId) {
      cancelAnimationFrame(this.pendingRenderFrameId);
      this.pendingRenderFrameId = 0;
    }
    this.pendingRenderTimeMs = null;
  }

  private scheduleRenderFrame(tMs: number) {
    this.pendingRenderTimeMs = tMs;
    if (this.pendingRenderFrameId) return;
    this.pendingRenderFrameId = requestAnimationFrame(() => {
      this.pendingRenderFrameId = 0;
      const fallbackMs = this.pendingRenderTimeMs;
      this.pendingRenderTimeMs = null;
      if (this.disposed || !this.styleReady) return;
      const latestMs = this.currentTimeMs() ?? fallbackMs;
      if (latestMs !== null && latestMs !== undefined) {
        this.renderFrame(latestMs);
      }
    });
  }

  private sunAt(tMs: number, lat: number, lng: number) {
    const bucketMs = Math.floor(tMs / 5_000);
    const latBucket = Math.round(lat * 10);
    const lngBucket = Math.round(lng * 10);
    if (
      this.cachedSun &&
      this.cachedSun.bucketMs === bucketMs &&
      this.cachedSun.latBucket === latBucket &&
      this.cachedSun.lngBucket === lngBucket
    ) {
      return this.cachedSun.sun;
    }
    const sun = sunPosition(new Date(tMs), lat, lng);
    this.cachedSun = { bucketMs, latBucket, lngBucket, sun };
    return sun;
  }

  private renderFrame(tMs: number) {
    this.cancelScheduledRender();
    const map = this.map;
    const replayState = this.state.replay;
    const replay = replayState.replay;
    if (!map || !replay) return;

    const overlays = resolveOverlays(replayState.overlays);
    const camera = computeSceneCamera(map);
    const positions = scalePoses(
      pilotPoses({
        colorFor: replayState.colorFor,
        followId: replayState.followId,
        relief: this.currentRelief,
        replay,
        timeMs: tMs,
      }),
      camera,
    );

    const deck = this.deck;
    if (deck) {
      const fovy = map.getVerticalFieldOfView();
      if (fovy !== this.deckFovy) {
        this.deckFovy = fovy;
        const views = [new deck.bundle.CameraView({ fovy, rollDeg: () => map.getRoll() })];
        deck.overlay.setProps({ views } as unknown as Parameters<typeof deck.overlay.setProps>[0]);
      }
      deck.overlay.setProps({
        layers: buildReplayLayers({
          analyses: replayState.analyses,
          bearing: map.getBearing(),
          bundle: deck.bundle,
          camera,
          cameraMode: replayState.cameraMode,
          cohesionRules: replayState.cohesionRules,
          followId: replayState.followId,
          groundProfiles: replayState.groundProfiles,
          groundZAt: this.scaledGroundZAt,
          onFollowPilot: replayState.onFollowPilot,
          onPilotHover: this.setCanvasCursor,
          onSeek: replayState.onSeek,
          overlayScale: this.deckOverlayScale,
          overlays,
          positions,
          previewMs: this.previewMs,
          relief: this.currentRelief,
          replay,
          staticLayers: {
            ghostLayers: this.ghostLayers,
            pickLayer: this.pickLayer,
            thermalBeacons: this.thermalBeacons,
            thermalLayers: this.thermalLayers,
            airspaceLayers: this.airspaceLayers,
            siteLayers: this.siteLayers,
            xcRouteLayers: this.xcRouteLayers,
            towRoadLayers: this.towRoadLayers,
            plannedRouteLayers: this.plannedRouteLayers,
            reachContourLayers: this.reachContourLayers,
          },
          timeMs: tMs,
          trackData: this.trackData,
        }),
      });
      applyDeckLayers(deck.overlay);
    }

    const shadowSource = map.getSource(SHADOW_SOURCE) as GeoJSONSource | undefined;
    if (shadowSource) {
      const centre = map.getCenter();
      const shadows = gliderShadows(positions, this.sunAt(tMs, centre.lat, centre.lng), (lngLat) =>
        map.queryTerrainElevation(lngLat),
      );
      if (shadows.features.length > 0) {
        this.hadShadows = true;
        void shadowSource.setData(shadows);
      } else if (this.hadShadows) {
        this.hadShadows = false;
        void shadowSource.setData(EMPTY_FC);
      }
    }
  }

  private lightScene(tMs: number) {
    const map = this.map;
    if (!map) return;
    const centre = map.getCenter();
    const sun = this.sunAt(tMs, centre.lat, centre.lng);
    const azimuth = Math.round(sun.azimuthDeg);
    const elevation = Math.max(5, Math.round(sun.elevationDeg));
    const key = `${azimuth}/${elevation}/${Boolean(map.getLayer(RELIEF_LAYER))}/${Boolean(this.deck)}`;
    if (key === this.sunDirection) return;
    this.sunDirection = key;

    map.setSky(skyForSunElevation(sun.elevationDeg));
    if (map.getLayer(RELIEF_LAYER)) {
      map.setPaintProperty(RELIEF_LAYER, "hillshade-illumination-direction", azimuth);
    }
    const deck = this.deck;
    if (!deck) return;
    const azimuthRad = degreesToRadians(azimuth);
    const elevationRad = degreesToRadians(elevation);
    const goldenFactor = 1 - clamp((sun.elevationDeg - 8) / 26, 0, 1);
    const sunColor: [number, number, number] = [
      255,
      Math.round(246 - goldenFactor * 38),
      Math.round(230 - goldenFactor * 68),
    ];
    const { AmbientLight, DirectionalLight, LightingEffect } = deck.bundle;
    deck.overlay.setProps({
      effects: [
        new LightingEffect({
          ambient: new AmbientLight({ color: [242, 246, 255], intensity: 0.88 }),
          sun: new DirectionalLight({
            color: sunColor,
            direction: [
              -Math.sin(azimuthRad) * Math.cos(elevationRad),
              -Math.cos(azimuthRad) * Math.cos(elevationRad),
              -Math.sin(elevationRad),
            ],
            intensity: 1.65,
          }),
        }),
      ],
    });
  }

  private resubscribeClock() {
    this.unsubscribeClock();
    const { clock, replay } = this.state.replay;
    if (!clock || !replay || !this.map || !this.styleReady) return;
    this.activeClock = clock;
    this.renderFrame(clock.timeMs);
    this.lightScene(clock.timeMs);
    this.clockUnsubscribe = clock.subscribe((tMs) => {
      this.lightScene(tMs);
      // A camera loop with a pilot to follow draws the gliders itself, in step
      // with the camera; a second writer would draw them a frame apart.
      if (this.wakeCameraLoop && this.scaledFollowedFrame()) this.wakeCameraLoop();
      else this.scheduleRenderFrame(tMs);
    });
  }

  private unsubscribeClock() {
    this.clockUnsubscribe?.();
    this.clockUnsubscribe = null;
    this.activeClock = null;
  }

  private attachMoveListener() {
    this.detachMoveListener();
    const map = this.map;
    if (!map) return;
    const onMove = () => {
      if (this.applyingCameraPose) return;
      const tMs = this.activeClock?.timeMs ?? this.state.replay.clock?.timeMs;
      if (tMs !== undefined) this.scheduleRenderFrame(tMs);
    };
    map.on("move", onMove);
    this.moveCleanup = () => {
      map.off("move", onMove);
    };
  }

  private detachMoveListener() {
    this.moveCleanup?.();
    this.moveCleanup = null;
  }

  private transitionCameraMode(
    previous: ReplayCameraMode,
    next: ReplayCameraMode,
    preStopPose?: CameraPose,
  ) {
    const map = this.map;
    if (!map || !this.styleReady || previous === next) return;
    const duration = prefersReducedMotion() ? 0 : 480;

    if (next === "top") {
      const bounds = this.state.replay.replay?.bounds() ?? this.state.replay.activeBounds;
      if (bounds) {
        this.flyToBounds(bounds, 0, this.replayFitPadding(), true);
      } else {
        map.easeTo({ bearing: 0, duration, pitch: 0, roll: 0 });
      }
      return;
    }

    if (next === "free" && previous !== "free") {
      const current = preStopPose ?? readMapPose(map);
      if (previous === "fpv") {
        const frame = this.scaledFollowedFrame();
        map.easeTo({
          bearing: current.bearing,
          center: frame?.lngLat ?? current.center,
          duration,
          pitch: FREE_PITCH_DEG,
          roll: 0,
          zoom: 11.8,
        });
        return;
      }
      const settledPitch = previous === "top" ? FREE_PITCH_DEG : clamp(current.pitch, 20, 68);
      map.easeTo({
        bearing: current.bearing,
        center: current.center,
        duration,
        pitch: settledPitch,
        roll: 0,
        ...(current.zoom !== undefined ? { zoom: clamp(current.zoom, 8, 15.5) } : {}),
      });
    }
  }

  private configureGestures() {
    this.detachGestures();
    const map = this.map;
    if (!map) return;
    const tracking = isTrackingCameraMode(this.state.replay.cameraMode);
    const navigationHandlers = [
      map.boxZoom,
      map.doubleClickZoom,
      map.dragPan,
      map.dragRotate,
      map.keyboard,
      map.scrollZoom,
      map.touchZoomRotate,
    ];
    for (const handler of navigationHandlers) {
      if (tracking) handler.disable();
      else handler.enable();
    }
    if (!tracking) return;

    const surface = map.getCanvasContainer();
    const canvas = map.getCanvas();
    const pointers = new Map<number, { x: number; y: number }>();
    const previousSurfaceTouchAction = surface.style.touchAction;
    const previousSurfaceOverscroll = surface.style.overscrollBehavior;
    const previousCanvasTouchAction = canvas.style.touchAction;
    surface.style.touchAction = "none";
    surface.style.overscrollBehavior = "none";
    canvas.style.touchAction = "none";
    canvas.style.cursor = "grab";

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      event.preventDefault();
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      this.trackingDragging = true;
      if (!surface.hasPointerCapture(event.pointerId)) surface.setPointerCapture(event.pointerId);
      canvas.style.cursor = "grabbing";
      this.wakeCameraLoop?.();
    };
    const onPointerMove = (event: PointerEvent) => {
      const previous = pointers.get(event.pointerId);
      if (!previous) return;
      const next = { x: event.clientX, y: event.clientY };
      if (pointers.size === 1) {
        this.orbitAutoDrift = false;
        this.controller?.rotate?.(-(next.x - previous.x) * 0.22, -(next.y - previous.y) * 0.18);
      } else if (pointers.size === 2 && this.controller?.scale) {
        const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)?.[1];
        if (other) {
          const before = pointerDistance(previous, other);
          const after = pointerDistance(next, other);
          if (before > 0 && after > 0) this.controller.scale(clamp(before / after, 0.8, 1.25));
        }
      }
      pointers.set(event.pointerId, next);
      this.wakeCameraLoop?.();
      event.preventDefault();
    };
    const onPointerEnd = (event: PointerEvent) => {
      pointers.delete(event.pointerId);
      if (surface.hasPointerCapture(event.pointerId)) {
        surface.releasePointerCapture(event.pointerId);
      }
      if (pointers.size === 0) {
        this.trackingDragging = false;
        canvas.style.cursor = "grab";
      }
    };
    const onDoubleClick = () => this.recenterLook();
    const onWheel = (event: WheelEvent) => {
      if (!this.controller?.scale) return;
      event.preventDefault();
      this.controller.scale(cameraScaleForWheel(event.deltaY, event.deltaMode));
      this.wakeCameraLoop?.();
    };

    surface.addEventListener("pointerdown", onPointerDown, { passive: false });
    surface.addEventListener("pointermove", onPointerMove, { passive: false });
    surface.addEventListener("pointerup", onPointerEnd);
    surface.addEventListener("pointercancel", onPointerEnd);
    surface.addEventListener("dblclick", onDoubleClick);
    surface.addEventListener("wheel", onWheel, { passive: false, capture: true });
    this.gestureCleanup = () => {
      this.trackingDragging = false;
      surface.removeEventListener("pointerdown", onPointerDown);
      surface.removeEventListener("pointermove", onPointerMove);
      surface.removeEventListener("pointerup", onPointerEnd);
      surface.removeEventListener("pointercancel", onPointerEnd);
      surface.removeEventListener("dblclick", onDoubleClick);
      surface.removeEventListener("wheel", onWheel, { capture: true });
      canvas.style.cursor = "";
      surface.style.touchAction = previousSurfaceTouchAction;
      surface.style.overscrollBehavior = previousSurfaceOverscroll;
      canvas.style.touchAction = previousCanvasTouchAction;
      for (const handler of navigationHandlers) handler.enable();
    };
  }

  private detachGestures() {
    this.gestureCleanup?.();
    this.gestureCleanup = null;
  }

  private configureCameraLoop() {
    this.stopCameraLoop();
    const map = this.map;
    const cameraMode = this.state.replay.cameraMode;
    if (!map || !this.styleReady || !isTrackingCameraMode(cameraMode)) {
      return;
    }

    const reducedMotion = prefersReducedMotion();
    const controller = createCameraController(cameraMode, { reducedMotion });
    const initialTarget = this.scaledFollowedFrame();
    controller.reset(readMapPose(map), initialTarget);
    this.controller = controller;
    this.orbitAutoDrift = cameraMode === "orbit" && !reducedMotion;
    if (cameraMode !== "fpv" && this.defaultVerticalFov !== null) {
      map.setVerticalFieldOfView(this.defaultVerticalFov);
    }
    map.setCenterClampedToGround(false);
    const previousMaxZoom = map.getMaxZoom();
    if (cameraMode === "fpv") {
      map.setMaxPitch(PILOT_PITCH_MAX_DEG);
      map.setMaxZoom(Math.max(previousMaxZoom, PILOT_MAX_ZOOM));
    }

    let frameId = 0;
    let lastNow: number | null = null;
    let lastApplied: CameraPose | null = null;
    let lastRenderedMs: number | null = null;
    let lastView: CameraView | null = null;
    let idleFrames = 0;
    let stopped = false;

    const scheduleNext = () => {
      if (stopped || frameId !== 0) return;
      frameId = requestAnimationFrame(step);
    };

    const wake = () => {
      if (stopped) return;
      idleFrames = 0;
      if (frameId === 0) {
        lastNow = null;
        frameId = requestAnimationFrame(step);
      }
    };

    const step = (now: number) => {
      frameId = 0;
      if (stopped) return;
      const dtSeconds = lastNow === null ? 1 / 60 : Math.min(0.1, (now - lastNow) / 1000);
      lastNow = now;
      const frame = this.scaledFollowedFrame();
      const clock = this.state.replay.clock;
      if (!frame || !clock) {
        lastNow = null;
        return;
      }
      const followId = this.state.replay.followId;
      const analysis = followId ? this.state.replay.analyses.get(followId) : undefined;
      const circling = clock.playing && analysis ? circlingAt(analysis, clock.timeMs) : false;
      const pose = controller.update(frame, dtSeconds, readMapPose(map), { circling });

      let poseMoved = false;
      if (pose && !sameCameraPose(pose, lastApplied)) {
        this.applyingCameraPose = true;
        let appliedPose: CameraPose | null;
        try {
          appliedPose = applyMapPose(map, pose);
        } finally {
          this.applyingCameraPose = false;
        }
        if (appliedPose) {
          lastApplied = pose;
          poseMoved = true;
          const nextOverlayScale =
            cameraMode === "fpv" ? 1 : cameraOverlayScale(appliedPose, frame);
          if (Math.abs(nextOverlayScale - this.deckOverlayScale) > 0.08) {
            this.deckOverlayScale = nextOverlayScale;
            this.rebuildGhostLayers();
          }
        }
      }
      if (poseMoved || clock.timeMs !== lastRenderedMs) {
        lastRenderedMs = clock.timeMs;
        this.renderFrame(clock.timeMs);
      }
      const look = controller.look?.();
      if (pose && look) {
        const view: CameraView = {
          bearingDeg: normalizeDegrees(pose.bearing),
          pitchDeg: pose.pitch,
          rollDeg: pose.roll ?? 0,
          lookBearingOffsetDeg: look.bearingOffsetDeg,
          lookPitchDeg: look.pitchDeg,
          verticalFovDeg: pose.verticalFovDeg ?? map.getVerticalFieldOfView(),
        };
        if (cameraViewMoved(view, lastView)) {
          lastView = view;
          this.state.replay.onCameraViewChange?.(view);
        }
      }

      const keepDrifting = this.orbitAutoDrift && frame.airborne;
      if (clock.playing || this.trackingDragging || keepDrifting) {
        idleFrames = 0;
        scheduleNext();
      } else if (poseMoved) {
        idleFrames = 0;
        scheduleNext();
      } else if (idleFrames < 2) {
        idleFrames += 1;
        scheduleNext();
      } else {
        lastNow = null;
      }
    };

    this.wakeCameraLoop = wake;
    scheduleNext();

    this.cameraLoopCleanup = () => {
      stopped = true;
      if (frameId !== 0) cancelAnimationFrame(frameId);
      if (this.wakeCameraLoop === wake) this.wakeCameraLoop = null;
      this.orbitAutoDrift = false;
      if (this.controller === controller) this.controller = null;
      if (cameraMode === "fpv" && this.defaultVerticalFov !== null) {
        this.map?.setVerticalFieldOfView(this.defaultVerticalFov);
      }
      this.map?.setCenterClampedToGround(true);
      if (cameraMode === "fpv") {
        this.map?.setRoll(0);
        this.map?.setMaxPitch(MAP_MAX_PITCH_DEG);
        this.map?.setMaxZoom(previousMaxZoom);
      }
    };
  }

  private stopCameraLoop() {
    this.cameraLoopCleanup?.();
    this.cameraLoopCleanup = null;
  }

  private resetCameraController() {
    if (!this.map || !this.controller) return;
    const frame = this.scaledFollowedFrame();
    if (!frame) return;
    this.controller.reset(readMapPose(this.map), frame);
    this.wakeCameraLoop?.();
  }

  private scaledFollowedFrame(): PilotFrame | undefined {
    const { clock, followId, replay } = this.state.replay;
    if (!replay || !clock || !followId) return undefined;
    if (!replay.pilots.some(({ flightId }) => flightId === followId)) return undefined;
    const frame = replay.frameAt(followId, clock.timeMs);
    if (this.currentRelief === 1) return frame;
    return { ...frame, altitudeM: frame.altitudeM * this.currentRelief };
  }
}
