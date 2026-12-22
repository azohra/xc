// Shared free-flight contracts: flight tracks, summaries, replay state,
// camera poses, pilot polars, instrument tasks, ghost racing, and route overlays.

export type LatLon = {
  lat: number;
  lon: number;
};

/** GeoJSON coordinate order: [longitude, latitude]. */
export type LonLat = [number, number];

export const flightHighlightKinds = [
  "takeoff",
  "landing",
  "max-altitude",
  "best-climb",
  "max-speed",
] as const;
export type FlightHighlightKind = (typeof flightHighlightKinds)[number];

// value unit depends on kind: meters (max-altitude), m/s (best-climb),
// km/h (max-speed), and 0 for takeoff/landing.
export type FlightHighlight = { kind: FlightHighlightKind; timeMs: number; value: number };

// The wind the pilot's instrument estimated in flight, as it logged it:
// columnar, seconds from the track's startMs, direction the wind blows from.
export type LoggedWind = { seconds: number[]; fromDeg: number[]; speedKmh: number[] };

// Columnar track object: arrays are index-aligned; seconds are offsets from
// startMs and strictly increasing. altitudesBaro is null when the logger
// recorded no usable pressure channel; geometry and displayed altitude use
// `altitudes` (GPS, matching the DEM's MSL frame), vario prefers baro when present.
export type FlightTrackFile = {
  version: 1 | 2;
  id: string;
  startMs: number;
  seconds: number[];
  longitudes: number[];
  latitudes: number[];
  altitudes: number[];
  altitudesBaro: number[] | null;
  wind?: LoggedWind | null;
};

export const FLIGHT_TRACK_VERSION = 2 as const;

// [west, south, east, north]
export type FlightBounds = [number, number, number, number];

export type FlightSummary = {
  id: string;
  pilotName: string;
  flightDate: string;
  bounds: FlightBounds;
  pilotId?: string;
  title?: string | null;
  wing?: string | null;
  notes?: string | null;
  siteId?: string | null;
  siteName?: string | null;
  siteSlug?: string | null;
  regionName?: string | null;
  startMs?: number;
  endMs?: number;
  durationSeconds?: number;
  trackKm?: number;
  xcKm?: number | null;
  xcPoints?: number | null;
  xcRouteType?: string | null;
  maxAltitudeM?: number;
  maxClimbMs?: number;
  maxSinkMs?: number;
  maxSpeedKmh?: number;
  highlights?: FlightHighlight[];
  isOwn?: boolean;
};

export const replayCameraModes = ["free", "chase", "orbit", "fpv", "top"] as const;
export type ReplayCameraMode = (typeof replayCameraModes)[number];

export function isTrackingCameraMode(mode: ReplayCameraMode): boolean {
  return mode === "chase" || mode === "orbit" || mode === "fpv";
}

export const replaySyncModes = ["clock", "takeoff"] as const;
export type ReplaySyncMode = (typeof replaySyncModes)[number];

// Maximum number of flights replayed simultaneously in a single 3D session.
export const MAX_COMPARE_FLIGHTS = 10;

export const trackColorModes = [
  "performance",
  "vario",
  "altitude",
  "agl",
  "pilot",
  "ghost",
] as const;
export type TrackColorMode = (typeof trackColorModes)[number];

export type ReplayOverlayOptions = {
  curtain: boolean;
  thermals: boolean;
  airspace: boolean;
  airspaceCeiling?: boolean;
  sites: boolean;
  tethers: boolean;
  xcRoute: boolean;
  ghosts?: boolean;
  towRoads?: boolean;
  plannedRoute?: boolean;
  reachContours?: boolean;
  relief: 1 | 1.5;
};

export const DEFAULT_REPLAY_OVERLAYS: ReplayOverlayOptions = {
  curtain: true,
  thermals: true,
  airspace: false,
  airspaceCeiling: false,
  sites: false,
  tethers: false,
  xcRoute: false,
  ghosts: true,
  towRoads: false,
  plannedRoute: false,
  reachContours: false,
  relief: 1,
};

export type ReplayLandingZone = {
  id: string;
  label: string;
  latitude: number;
  longitude: number;
};

export type ReplaySite = {
  id: string;
  name: string;
  slug: string;
  launchLatitude: number;
  launchLongitude: number;
  launchElevationM: number | null;
  landingZones: ReplayLandingZone[];
};

export type CohesionRules = {
  warningKm: number;
  hardKm: number;
};

export type XcRouteTurnpoint = {
  label: string;
  lngLat: [number, number];
  altitudeM: number | null;
  kind: "start" | "turnpoint" | "finish" | "closing-in" | "closing-out";
};

export type XcRouteLeg = {
  name: string;
  distanceKm: number;
  from: [number, number, number];
  to: [number, number, number];
};

export type XcRouteOverlay = {
  flightId: string;
  routeType: string;
  distanceKm: number;
  points: number;
  turnpoints: XcRouteTurnpoint[];
  legs: XcRouteLeg[];
  closingGap: {
    from: [number, number, number];
    to: [number, number, number];
    distanceKm: number;
  } | null;
  /** Exact closing gap in metres when this is a closed/triangle/O&R route, else null. */
  closingGapM?: number | null;
  /** True when the closed-circuit gap satisfies HPAC/FAI 400 m closure. */
  fai400mClosed?: boolean | null;
};

// One pilot's interpolated state at the replay clock's current time.
// airborne is false before the track's first fix and after its last;
// trackFraction is progress along the stored line for line-gradient reveals.
export type PilotFrame = {
  lngLat: [number, number];
  altitudeM: number;
  headingDeg: number;
  speedKmh: number;
  varioMs: number;
  // Degrees a second, clockwise positive: what banks the wing into a turn.
  turnRateDegS: number;
  airborne: boolean;
  trackFraction: number;
};

// Camera pose produced by a controller each frame. center + targetAltitudeM
// is its 3D look-at target; position is the camera placement in
// lng/lat/altitude metres, where zoom is ignored. verticalFovDeg is an
// optical zoom for position cameras.
export type CameraPose = {
  center: [number, number];
  targetAltitudeM?: number;
  position?: [number, number, number];
  bearing: number;
  pitch: number;
  verticalFovDeg?: number;
  // Degrees about the view axis, clockwise; the pilot's eyes bank with the
  // wing. Every other camera flies level.
  roll?: number;
  zoom?: number;
  // How near the terrain a position camera may come; the pilot's eyes ride
  // closer than a chase camera would.
  groundClearanceM?: number;
  // Whether the look-at target is lifted onto the terrain when it falls below
  // it (default true). The pilot's gaze point is only a direction, so it may
  // sit underground without pulling the view up.
  clampTargetToGround?: boolean;
};

/** Where the Pilot view points now, for a cockpit HUD. */
export type CameraView = {
  /** Compass bearing of the view, [0, 360). */
  bearingDeg: number;
  /** 0 looks straight down, 90 at the horizon. */
  pitchDeg: number;
  /** Clockwise tilt of the camera about its view axis. */
  rollDeg: number;
  /** The pilot's head turned from the direction of flight, right positive. */
  lookBearingOffsetDeg: number;
  /** The pilot's own head pitch; centred at `PILOT_PITCH_DEFAULT_DEG`. */
  lookPitchDeg: number;
  verticalFovDeg: number;
};

// Projection handle for screen-space decluttering and minimum-size scaling in 3D scenes.
export type SceneCamera = {
  pixelsPerMetreAt: (position: [number, number, number]) => number;
  project: (position: [number, number, number]) => [number, number] | null;
  viewportWidth?: number;
  viewportHeight?: number;
  verticalFovDeg?: number;
};

// Aerodynamic polar and launch envelope for a free-flight wing class.
export type PilotPolar = {
  id: string;
  label: string;
  trimSpeedKmh: number;
  trimSinkMs: number;
  halfBarSpeedKmh: number;
  halfBarSinkMs: number;
  fullBarSpeedKmh: number;
  fullBarSinkMs: number;
  climbEfficiency: number;
  thermalEntrySec: number;
  maxSafeLaunchWindKmh: number;
  maxSafeGustKmh: number;
};

// Flight instrument task definition shared by XCTrack (.xctsk) and SeeYou (.cup) exporters.
export type InstrumentTurnpointType = "TAKEOFF" | "SSS" | "TURNPOINT" | "ESS" | "GOAL";

export type InstrumentTurnpoint = {
  name: string;
  code?: string;
  description?: string;
  latitude: number;
  longitude: number;
  elevationM?: number;
  radiusM?: number;
  type?: InstrumentTurnpointType;
};

export type InstrumentTask = {
  name?: string;
  country?: string;
  turnpoints: readonly InstrumentTurnpoint[];
  sss?: {
    type?: "RACE" | "ELAPSED-TIME";
    direction?: "EXIT" | "ENTER";
    timeGates?: string[];
  };
  goal?: {
    type?: "CYLINDER" | "LINE";
    deadline?: string;
  };
};

// --- Ghost racing & route overlays ---

export type GhostTrackMeta = {
  id: string;
  label: string;
  pilotName: string;
  wing?: string | null;
  date?: string | null;
  distanceKm?: number | null;
  /** Optional accent hex color; defaults to luminescent ghost cyan. */
  color?: string;
  track: FlightTrackFile;
  summary?: FlightSummary;
};

export type GhostDelta = {
  ghostId: string;
  label: string;
  /** Hero distance minus ghost distance along track at the current replay time (+ = hero ahead). */
  deltaKm: number;
  /** Hero altitude minus ghost altitude in metres (+ = hero higher). */
  deltaAltM: number;
  /** Straight-line horizontal separation between hero and ghost in km. */
  horizontalSeparationKm: number;
  ghostAirborne: boolean;
  heroTrackKm: number;
  ghostTrackKm: number;
  ghostAltitudeM: number;
};

export type TowRoadOverlay = {
  id: string;
  name: string;
  surface?: string;
  orientationDeg?: number;
  coordinates: readonly ([number, number] | [number, number, number])[];
  color?: [number, number, number, number];
};

export type PlannedRouteWaypoint = {
  label: string;
  lngLat: [number, number];
  altitudeM?: number | null;
  radiusM?: number;
  kind?: "launch" | "tow-release" | "turnpoint" | "goal" | "landing";
};

export type PlannedRouteLeg = {
  name?: string;
  from: [number, number, number];
  to: [number, number, number];
  distanceKm?: number;
  etaSeconds?: number;
};

export type PlannedRouteOverlay = {
  id?: string;
  name: string;
  waypoints: PlannedRouteWaypoint[];
  path: readonly [number, number, number][];
  legs?: PlannedRouteLeg[];
  color?: [number, number, number, number];
};

export type ReachContourOverlay = {
  id: string;
  label: string;
  probabilityPct?: number;
  distanceKm?: number;
  /** Exterior ring (plus optional holes) in [lng, lat] or [lng, lat, altM]. */
  polygon: readonly (readonly ([number, number] | [number, number, number])[])[];
  altitudeM?: number;
  fillColor?: [number, number, number, number];
  lineColor?: [number, number, number, number];
};
