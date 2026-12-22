import {
  DEFAULT_REPLAY_OVERLAYS,
  analyzeFlight,
  createReplay,
  ghostTrackToReplayEntry,
  summarizeFlightTrack,
  type FlightAnalysis,
  type FlightTrackFile,
  type GhostTrackMeta,
  type Replay,
  type ReplayCameraMode,
  type ReplaySite,
  type XcRouteOverlay,
} from "@azohra/xc.core";
import { describe, expect, it, vi } from "vitest";
import {
  AIRSPACE_PICKABLE_LAYER_IDS,
  GLIDER_MIN_PX,
  buildAirspaceLayers,
  buildGhostLayers,
  buildGhostRaceLayers,
  buildPlannedRouteLayers,
  buildReachContourLayers,
  buildReplayLayers,
  buildSiteLayers,
  buildTowRoadLayers,
  buildTrackData,
  buildXcRouteLayers,
  declutterSiteLabels,
  declutterTetherLabels,
  declutterThermalBeacons,
  lastRevealedVertex,
  pilotPoses,
  scalePoses,
  type BinaryLineLayerData,
  type DeckBundle,
  type SceneCamera,
  type SitePin,
  type TetherDatum,
  type ThermalBeaconDatum,
} from "../src/deck.js";
import { suspensionLines, type SuspensionLine } from "../src/glider-mesh.js";

function makeBeacon(id: number, x: number, y: number, gainM: number): ThermalBeaconDatum {
  return {
    flightId: "f1",
    gainM,
    lngLat: [x, y],
    startMs: id * 1000,
    position: [x, y, 2500],
    text: `+${gainM} m · +2.0 m/s`,
    strong: gainM >= 800,
    isHero: true,
  };
}

function makeTether(
  label: string,
  x: number,
  y: number,
  { distanceKm = 0.25, priority = 0 }: { distanceKm?: number; priority?: number } = {},
): TetherDatum {
  return {
    source: [x - 10, y, 2000],
    target: [x + 10, y, 2000],
    midpoint: [x, y, 2016],
    color: [52, 211, 153, 215],
    textColor: [110, 231, 183],
    label,
    distanceKm,
    priority,
  };
}

function makeSitePin(label: string, kind: "launch" | "lz", x: number, y: number): SitePin {
  return {
    position: [x, y, 1000],
    topPosition: [x, y, 1040],
    label,
    kind,
  };
}

function flatCamera(viewportWidth: number, viewportHeight: number): SceneCamera {
  return {
    viewportWidth,
    viewportHeight,
    pixelsPerMetreAt: () => 1,
    project: ([x, y]) => [x, y],
  };
}

class FakeLayer {
  readonly id: string;
  readonly props: Record<string, unknown>;
  constructor(props: Record<string, unknown>) {
    this.id = typeof props.id === "string" ? props.id : "";
    this.props = props;
  }
  clone(overrides: Record<string, unknown>) {
    return new FakeLayer({ ...this.props, ...overrides });
  }
}

class FakeLineLayer extends FakeLayer {}
class FakePathLayer extends FakeLayer {}
class FakeDataFilterExtension {}
class FakePathStyleExtension {}

function fakeBundle(): DeckBundle {
  return {
    DataFilterExtension: FakeDataFilterExtension,
    PathStyleExtension: FakePathStyleExtension,
    IconLayer: FakeLayer,
    LineLayer: FakeLineLayer,
    PathLayer: FakePathLayer,
    PolygonLayer: FakeLayer,
    ScatterplotLayer: FakeLayer,
    SimpleMeshLayer: FakeLayer,
    SolidPolygonLayer: FakeLayer,
    TextLayer: FakeLayer,
    TripsLayer: FakeLayer,
    ColumnLayer: FakeLayer,
  } as unknown as DeckBundle;
}

function straightTrack(
  id: string,
  startMs: number,
  speedDegPerStep: number,
  altM: number,
  steps = 40,
): FlightTrackFile {
  return {
    version: 2,
    id,
    startMs,
    seconds: Array.from({ length: steps }, (_, i) => i * 10),
    longitudes: Array.from({ length: steps }, (_, i) => -109.5 + i * speedDegPerStep),
    latitudes: Array.from({ length: steps }, () => 51.5),
    altitudes: Array.from({ length: steps }, (_, i) => altM + i * 2),
    altitudesBaro: null,
  };
}

describe("scalePoses", () => {
  it("enforces minimum pixel size and clamps extreme enlargement at far zoom", () => {
    const basePose = {
      altitudeM: 2100,
      bankDeg: 0,
      color: [56, 189, 248] as [number, number, number],
      flightId: "p1",
      headingDeg: 90,
      label: "Pilot",
      pilotName: "Pilot",
      pitchDeg: 0,
      position: [-112.0, 52.5, 2100] as [number, number, number],
    };

    const close = scalePoses([basePose], { pixelsPerMetreAt: () => 10, project: () => [0, 0] });
    expect(close[0]!.enlargement).toBe(1);

    const mid = scalePoses(
      [basePose],
      { pixelsPerMetreAt: () => 0.1, project: () => [0, 0] },
      GLIDER_MIN_PX,
    );
    expect(mid[0]!.enlargement).toBeCloseTo(GLIDER_MIN_PX / (9.4 * 0.1), 4);

    const space = scalePoses([basePose], { pixelsPerMetreAt: () => 1e-6, project: () => [0, 0] });
    expect(space[0]!.enlargement).toBe(1800);
  });
});

describe("declutterThermalBeacons", () => {
  it("excludes beacons colliding with higher-gain pills, glider anchors, or viewport edges", () => {
    const candidates = [
      makeBeacon(1, -500, 0, 1400), // off-screen left on 900px viewport -> skipped
      makeBeacon(2, 10, 10, 1300), // within 105px of reserved glider at (0, 0) -> skipped
      makeBeacon(3, -200, -100, 1200), // kept (#1)
      makeBeacon(4, -130, -90, 1100), // within 128x28px of #3 -> skipped
      makeBeacon(5, -200, -40, 1000), // clear vertically (>28px) -> kept (#2)
      makeBeacon(6, 200, -100, 900), // exceeds desktop cap of 2 -> skipped
    ];

    const desktop = declutterThermalBeacons(candidates, flatCamera(900, 700), [[0, 0]]);
    expect(desktop.map((b) => b.gainM)).toEqual([1200, 1000]);

    const mobile = declutterThermalBeacons(candidates, flatCamera(600, 700), [[0, 0]]);
    expect(mobile.map((b) => b.gainM)).toEqual([1200]);
  });
});

describe("declutterTetherLabels", () => {
  it("prevents overlapping pills in a 3-pilot thermal and prioritizes hero/breach tethers", () => {
    const tethers = [
      makeTether("peer-close", 10, 0, { distanceKm: 0.12, priority: 0 }),
      makeTether("hero-pair", 20, 4, { distanceKm: 0.25, priority: 1 }),
      makeTether("breach-pair", 15, 2, { distanceKm: 1.8, priority: 3 }),
      makeTether("clear-pair", 220, 0, { distanceKm: 0.4, priority: 0 }),
      makeTether("offscreen", 600, 0, { distanceKm: 0.3, priority: 2 }),
    ];

    const kept = declutterTetherLabels(tethers, flatCamera(900, 700));
    expect(kept.map((item) => item.label)).toEqual(["breach-pair", "clear-pair"]);
  });

  it("drops tether pills colliding with reserved pilot nameplates", () => {
    const tethers = [
      makeTether("over-pilot", 12, -16, { distanceKm: 0.18, priority: 1 }),
      makeTether("clear-of-pilot", 180, -16, { distanceKm: 0.35, priority: 1 }),
    ];
    const reserved = [{ x: 0, y: -22, halfW: 44, halfH: 18 }];

    const kept = declutterTetherLabels(tethers, flatCamera(900, 700), reserved);
    expect(kept.map((item) => item.label)).toEqual(["clear-of-pilot"]);
  });
});

describe("declutterSiteLabels", () => {
  it("prioritizes launch labels over overlapping LZ labels regardless of input order", () => {
    const pins = [
      makeSitePin("LZ · Valley floor", "lz", 10, 4),
      makeSitePin("Ridge Launch", "launch", 0, 0),
      makeSitePin("LZ · South field", "lz", 0, 42),
    ];

    const kept = declutterSiteLabels(pins, flatCamera(900, 700));
    expect(kept.map((pin) => pin.label)).toEqual(["Ridge Launch", "LZ · South field"]);
  });

  it("avoids reserved nameplate and tether boxes", () => {
    const pins = [makeSitePin("North", "launch", 0, 0), makeSitePin("South", "launch", 210, 0)];
    const reserved = [{ x: 0, y: -12, halfW: 44, halfH: 18 }];

    const kept = declutterSiteLabels(pins, flatCamera(900, 700), reserved);
    expect(kept.map((pin) => pin.label)).toEqual(["South"]);
  });
});

describe("buildXcRouteLayers decluttering", () => {
  it("prioritizes Start/Finish labels and drops colliding intermediate labels when zoomed out", () => {
    const bundle = fakeBundle();
    const xcRoute: XcRouteOverlay = {
      flightId: "f1",
      routeType: "Free Flight",
      distanceKm: 120,
      points: 120,
      turnpoints: [
        { label: "TP1", lngLat: [5, 5], altitudeM: 2000, kind: "turnpoint" },
        { label: "Start", lngLat: [0, 0], altitudeM: 2000, kind: "start" },
        { label: "Finish", lngLat: [200, 0], altitudeM: 1800, kind: "finish" },
      ],
      legs: [
        { name: "Leg 1", distanceKm: 50, from: [0, 0, 2000], to: [5, 5, 2000] },
        { name: "Leg 2", distanceKm: 70, from: [5, 5, 2000], to: [200, 0, 1800] },
      ],
      closingGap: null,
    };

    const layers = buildXcRouteLayers({
      bundle,
      camera: flatCamera(900, 700),
      groundZAt: () => 500,
      relief: 1,
      xcRoute,
    }) as unknown as FakeLayer[];

    const tpLabels = (layers.find((l) => l.id === "flight-xc-tp-labels")?.props.data ?? []) as {
      label: string;
    }[];
    // Start wins over colliding TP1 at (5, 5); Finish at (200, 0) stays clear.
    expect(tpLabels.map((d) => d.label)).toEqual(["Start", "Finish"]);
  });
});

describe("airspace picking", () => {
  it("reports the clicked zone by its own id, with the point under the pointer", () => {
    const onClickAirspace = vi.fn();
    const onHoverAirspace = vi.fn();
    const square = (west: number) => [
      [
        [west, 51],
        [west + 0.1, 51],
        [west + 0.1, 51.1],
        [west, 51],
      ],
    ];
    const zone = (id: string, category: string) => ({
      type: "Feature" as const,
      properties: { id, name: id, category, zoneClass: "D", floorM: 0, ceilingM: 2000 },
      geometry: { type: "MultiPolygon" as const, coordinates: [square(-110), square(-109)] },
    });
    const layers = buildAirspaceLayers({
      bundle: fakeBundle(),
      collection: { features: [zone("cz-1", "class_d"), zone("park-1", "national_park")] },
      onClickAirspace,
      onHoverAirspace,
    }) as unknown as FakeLayer[];

    const pickable = layers.filter((layer) => layer.props.pickable);
    expect(pickable.map((layer) => layer.id)).toEqual(AIRSPACE_PICKABLE_LAYER_IDS);
    for (const [index, id] of ["cz-1", "park-1"].entries()) {
      const { data, onClick, onHover } = pickable[index].props as {
        data: unknown[];
        onClick: (info: object) => void;
        onHover: (info: object) => void;
      };
      expect(data).toHaveLength(2);
      onClick({ object: data[1], coordinate: [-108.95, 51.05] });
      expect(onClickAirspace).toHaveBeenLastCalledWith(
        expect.objectContaining({ id, lngLat: [-108.95, 51.05] }),
      );
      onHover({ object: data[1] });
      expect(onHoverAirspace).toHaveBeenLastCalledWith(expect.objectContaining({ id }));
    }
  });
});

describe("buildReplayLayers & route overlays", () => {
  const emptyReplay = { pilots: [], startMs: 0 } as unknown as Replay;

  function gliderLayers(cameraMode: ReplayCameraMode): FakeLayer[] {
    return buildReplayLayers({
      analyses: new Map(),
      bearing: 0,
      bundle: fakeBundle(),
      camera: flatCamera(900, 700),
      cameraMode,
      followId: "hero",
      groundZAt: () => 500,
      onFollowPilot: () => {},
      onPilotHover: () => {},
      onSeek: () => {},
      overlayScale: 1,
      overlays: DEFAULT_REPLAY_OVERLAYS,
      positions: [
        {
          altitudeM: 1800,
          bankDeg: 0,
          color: [56, 189, 248],
          enlargement: 1,
          flightId: "hero",
          headingDeg: 90,
          label: "Pilot A\n1,800 m",
          pilotName: "Pilot Alpha",
          pitchDeg: 0,
          position: [-117.4, 49.3, 1800],
        },
      ],
      previewMs: null,
      relief: 1,
      replay: emptyReplay,
      staticLayers: {
        airspaceLayers: [],
        ghostLayers: [],
        pickLayer: null,
        siteLayers: [],
        thermalBeacons: [],
        thermalLayers: [],
        xcRouteLayers: [],
      },
      timeMs: 1000,
      trackData: new Map(),
    }) as unknown as FakeLayer[];
  }

  it("seats Pilot view in the cockpit: no body mesh, anti-aliased lines drawn over the wing", () => {
    const layers = gliderLayers("fpv");
    const byId = new Map(layers.map((layer) => [layer.id, layer]));
    expect(((byId.get("flight-gliders-pilot")?.props.data ?? []) as unknown[]).length).toBe(0);
    expect((byId.get("flight-gliders-cockpit")!.props.data as unknown[]).length).toBe(1);
    expect((byId.get("flight-gliders-lines")!.props.data as unknown[]).length).toBe(0);
    const cockpitLines = byId.get("flight-gliders-cockpit-lines")!;
    expect((cockpitLines.props.data as unknown[]).length).toBeGreaterThan(40);
    expect(cockpitLines.props.antialiasing).toBe(true);
    const order = layers.map((layer) => layer.id);
    expect(order.indexOf("flight-gliders-cockpit-lines")).toBeGreaterThan(
      order.indexOf("flight-gliders-canopy-accent"),
    );
    expect(((byId.get("flight-gliders-canopy")?.props.data ?? []) as unknown[]).length).toBe(1);
  });

  it.each([
    ["fpv", "flight-gliders-cockpit-lines"],
    ["chase", "flight-gliders-lines"],
  ] as const)("thins and fades the %s suspension lines up the cascade", (mode, id) => {
    const { data, getColor, getWidth } = gliderLayers(mode).find((layer) => layer.id === id)!
      .props as {
      data: object[];
      getColor: (line: object) => number[];
      getWidth: (line: object) => number;
    };
    const rig = suspensionLines();
    expect(data).toHaveLength(rig.length);
    const styles = (stage: SuspensionLine["stage"]) =>
      data
        .filter((_, index) => rig[index].stage === stage && rig[index].row !== "stabilo")
        .map((line) => ({ alpha: getColor(line)[3], width: getWidth(line) }));
    for (const [below, above] of [
      ["main", "mid"],
      ["mid", "gallery"],
    ] as const) {
      for (const measure of ["alpha", "width"] as const) {
        expect(Math.min(...styles(below).map((style) => style[measure]))).toBeGreaterThan(
          Math.max(...styles(above).map((style) => style[measure])),
        );
      }
    }
  });

  it("assembles ghost races, airspace prisms, Class B sheet, tow roads, planned routes, reach contours, and decluttered sites", () => {
    const bundle = fakeBundle();
    const startMs = Date.UTC(2027, 5, 21, 18, 0, 0);
    const heroFile = straightTrack("hero", startMs, 0.004, 2100);
    const ghostFile = straightTrack("ghost-1", startMs, 0.003, 1900);
    const heroSummary = summarizeFlightTrack(heroFile, { pilotName: "Hero Pilot" });
    const ghostMeta: GhostTrackMeta = {
      id: "ghost-1",
      label: "Reference Ghost",
      pilotName: "Ghost Pilot",
      track: ghostFile,
    };
    const replay = createReplay([
      { summary: heroSummary, file: heroFile },
      ghostTrackToReplayEntry(ghostMeta),
    ]);
    const analyses = new Map<string, FlightAnalysis>([["hero", analyzeFlight(heroFile)]]);
    const { byId } = buildTrackData({
      analyses,
      colorFor: () => "#e11d2e",
      fallbackGroundAt: () => 685,
      relief: 1,
      replay,
      trackColorMode: "vario",
    });

    const midMs = startMs + 200_000;
    const camera = flatCamera(1280, 720);
    const poses = scalePoses(
      pilotPoses({ colorFor: () => "#e11d2e", followId: "hero", replay, timeMs: midMs }),
      camera,
    );

    const ghostRace = buildGhostRaceLayers({
      bundle,
      followId: "hero",
      ghostPoses: poses.filter((p) => p.isGhost),
      overlayScale: 1,
      relMs: midMs - replay.startMs,
      replay,
      timeMs: midMs,
      trackData: byId,
    });
    expect(ghostRace.deltas).toHaveLength(1);
    expect(ghostRace.layers.map((l) => l.id)).toContain("flight-ghost-gliders-canopy");

    const airspaceLayers = buildAirspaceLayers({
      bounds: [-110, 51, -108, 52],
      bundle,
      collection: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            properties: {
              name: "CYR501",
              zoneClass: "R",
              category: "cyr",
              floorM: 0,
              ceilingM: 4500,
              weekdayOnly: false,
              transponderRequired: false,
            },
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [-109.5, 51.3],
                  [-109.0, 51.3],
                  [-109.0, 51.7],
                  [-109.5, 51.7],
                  [-109.5, 51.3],
                ],
              ],
            },
          },
        ],
      },
      showCeilingSheet: true,
    });
    expect(airspaceLayers.map((l) => l.id)).toContain("flight-airspace-prisms");
    expect(airspaceLayers.map((l) => l.id)).toContain("flight-airspace-class-b-sheet");
    const airspaceProps = (id: string) =>
      (airspaceLayers as unknown as FakeLayer[]).find((layer) => layer.id === id)!.props;
    // Highlighting works only on a pickable layer, whoever is listening.
    expect(airspaceProps("flight-airspace-prisms")).toMatchObject({
      autoHighlight: true,
      pickable: true,
    });
    expect((airspaceProps("flight-airspace-class-b-lattice").data as unknown[]).length).toBe(8);

    const sites: ReplaySite[] = [
      {
        id: "site-1",
        slug: "site-1",
        name: "Launch A",
        launchLatitude: 51.5,
        launchLongitude: -109.5,
        launchElevationM: 700,
        landingZones: [{ id: "lz-1", label: "LZ East", latitude: 51.5, longitude: -109.2 }],
      },
    ];
    const siteLayers = buildSiteLayers({ bundle, groundZAt: () => 700, relief: 1, sites });
    const towRoadLayers = buildTowRoadLayers({
      bundle,
      towRoads: [
        {
          id: "tow-1",
          name: "NS Tow Road",
          coordinates: [
            [-109.42, 51.45],
            [-109.42, 51.49],
          ],
        },
      ],
    });
    const plannedRouteLayers = buildPlannedRouteLayers({
      bundle,
      plannedRoute: {
        name: "Declared Task Line",
        waypoints: [
          { label: "Launch", lngLat: [-109.42, 51.47], kind: "launch" },
          { label: "Goal", lngLat: [-104.5, 50.9], kind: "goal" },
        ],
        path: [
          [-109.42, 51.47, 1500],
          [-104.5, 50.9, 1200],
        ],
      },
    });
    const reachContourLayers = buildReachContourLayers({
      bundle,
      reachContours: [
        {
          id: "p50-reach",
          label: "50% Ensemble Reach",
          polygon: [
            [
              [-109.5, 51.2],
              [-105.0, 51.2],
              [-105.0, 51.8],
              [-109.5, 51.8],
              [-109.5, 51.2],
            ],
          ],
        },
      ],
    });

    const layers = buildReplayLayers({
      analyses,
      bearing: 90,
      bundle,
      camera,
      cameraMode: "orbit",
      followId: "hero",
      groundZAt: () => 685,
      onFollowPilot: () => {},
      onPilotHover: () => {},
      onSeek: () => {},
      overlayScale: 1,
      overlays: {
        ...DEFAULT_REPLAY_OVERLAYS,
        airspace: true,
        sites: true,
        ghosts: true,
        towRoads: true,
        plannedRoute: true,
        reachContours: true,
      },
      positions: poses,
      previewMs: null,
      relief: 1,
      replay,
      staticLayers: {
        ghostLayers: buildGhostLayers({
          bundle,
          followId: "hero",
          overlayScale: 1,
          trackData: byId,
        }),
        pickLayer: null,
        thermalBeacons: [],
        thermalLayers: [],
        airspaceLayers,
        siteLayers,
        xcRouteLayers: [],
        towRoadLayers,
        plannedRouteLayers,
        reachContourLayers,
      },
      timeMs: midMs,
      trackData: byId,
    }) as unknown as FakeLayer[];

    const ids = layers.map((l) => l.id);
    expect(ids).toContain("flight-airspace-prisms");
    expect(ids).toContain("flight-gliders-canopy");
    expect(ids).toContain("flight-ghost-gliders-canopy");
    expect(ids).toContain("flight-tow-roads");
    expect(ids).toContain("flight-planned-route-path");
    expect(ids).toContain("flight-reach-contours-fill");
    expect(ids).toContain("flight-sites-stems");

    const ghostRibbon = ghostRace.layers.find(
      (l) => l.id === "flight-ghost-race-ribbon-ghost-1",
    ) as unknown as FakeLayer;
    expect(ghostRibbon).toBeInstanceOf(FakeLineLayer);
    expect(ghostRibbon.props.colorFormat).toBe("RGB");
    expect((ghostRibbon.props.data as BinaryLineLayerData).length).toBe(
      ghostFile.seconds.length - 1,
    );
  });

  it("preserves 100% full 1-second resolution in zero-copy binary LineLayer buffers for a 30,000-fix XC track", () => {
    const bundle = fakeBundle();
    const fixCount = 30_000;
    const startMs = Date.UTC(2026, 6, 12, 17, 0, 0);
    const seconds: number[] = [];
    const longitudes: number[] = [];
    const latitudes: number[] = [];
    const altitudes: number[] = [];

    for (let i = 0; i < fixCount; i += 1) {
      seconds.push(i);
      const angle = (i / 20) * Math.PI * 2;
      longitudes.push(-114.92 + i * 0.00004 + Math.cos(angle) * 0.0012);
      latitudes.push(51.02 + i * 0.00001 + Math.sin(angle) * 0.0008);
      altitudes.push(1600 + Math.sin(i / 600) * 800);
    }

    const longTrack: FlightTrackFile = {
      version: 2,
      id: "xc-30k",
      startMs,
      seconds,
      longitudes,
      latitudes,
      altitudes,
      altitudesBaro: null,
    };
    const summary = summarizeFlightTrack(longTrack, { pilotName: "Long XC Pilot" });
    const replay = createReplay([{ summary, file: longTrack }]);
    const { byId } = buildTrackData({
      analyses: new Map(),
      colorFor: () => "#e11d2e",
      fallbackGroundAt: () => 750,
      relief: 1,
      replay,
      trackColorMode: "vario",
    });

    const datum = byId.get("xc-30k");
    expect(datum).toBeDefined();
    expect(datum!.lines.length).toBe(29_999);
    expect(datum!.lines.sourcePositions.length).toBe(29_999 * 3);
    expect(datum!.lines.targetPositions.length).toBe(29_999 * 3);
    expect(datum!.lines.sourcePositions.buffer).toBe(datum!.lines.targetPositions.buffer);
    expect(datum!.lines.sourcePositions.byteOffset).toBe(0);
    expect(datum!.lines.targetPositions.byteOffset).toBe(3 * Float64Array.BYTES_PER_ELEMENT);
    expect(datum!.lines.colorsRgb.length).toBe(29_999 * 3);
    expect(datum!.lines.endTimesMs.length).toBe(29_999);
    expect(datum!.lines.endTimesMs[0]).toBe(1_000);
    expect(datum!.lines.endTimesMs[29_998]).toBe(29_999_000);
    expect(datum!.curtainQuads.length).toBeLessThanOrEqual(901);

    // O(log N) live-tip lookup welds cleanly across boundaries.
    expect(lastRevealedVertex(datum!.lines, -500, 0)).toBeNull();
    const initialTip = lastRevealedVertex(datum!.lines, 500, 0);
    expect(initialTip?.point).toEqual([longitudes[0], latitudes[0], altitudes[0]]);
    const midTip = lastRevealedVertex(datum!.lines, 15_000_500, 0);
    expect(midTip?.point).toEqual([longitudes[15_000], latitudes[15_000], altitudes[15_000]]);

    const midMs = startMs + 15_000_500;
    const camera = flatCamera(1280, 720);
    const poses = scalePoses(
      pilotPoses({ colorFor: () => "#e11d2e", followId: "xc-30k", replay, timeMs: midMs }),
      camera,
    );

    const layers = buildReplayLayers({
      analyses: new Map(),
      bearing: 0,
      bundle,
      camera,
      cameraMode: "orbit",
      followId: "xc-30k",
      groundZAt: () => 750,
      onFollowPilot: () => {},
      onPilotHover: () => {},
      onSeek: () => {},
      overlayScale: 1,
      overlays: DEFAULT_REPLAY_OVERLAYS,
      positions: poses,
      previewMs: null,
      relief: 1,
      replay,
      staticLayers: {
        airspaceLayers: [],
        ghostLayers: [],
        pickLayer: null,
        siteLayers: [],
        thermalBeacons: [],
        thermalLayers: [],
        xcRouteLayers: [],
      },
      timeMs: midMs,
      trackData: byId,
    }) as unknown as FakeLayer[];

    const historyLayer = layers.find((layer) => layer.id === "flight-history-colored-xc-30k");
    expect(historyLayer).toBeInstanceOf(FakeLineLayer);
    expect(historyLayer!.props.colorFormat).toBe("RGB");
    expect(historyLayer!.props.filterRange).toEqual([-1, 15_000_500]);

    const extensions = historyLayer!.props.extensions as unknown[];
    expect(extensions).toHaveLength(1);
    expect(extensions[0]).toBeInstanceOf(FakeDataFilterExtension);

    const binaryData = historyLayer!.props.data as BinaryLineLayerData;
    expect(binaryData.length).toBe(29_999);
    expect(binaryData.attributes.getSourcePosition).toEqual({
      value: datum!.lines.sourcePositions,
      size: 3,
    });
    expect(binaryData.attributes.getTargetPosition).toEqual({
      value: datum!.lines.targetPositions,
      size: 3,
    });
    expect(binaryData.attributes.getColor).toEqual({
      value: datum!.lines.colorsRgb,
      size: 3,
    });
    expect(binaryData.attributes.getFilterValue).toEqual({
      value: datum!.lines.endTimesMs,
      size: 1,
    });
  });
});
