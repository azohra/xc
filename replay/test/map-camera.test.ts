import type { CameraPose, CameraView } from "@azohra/xc.core";
import type { Map as MapLibreMap } from "maplibre-gl";
import { describe, expect, it, vi } from "vitest";
import {
  applyMapPose,
  cameraViewMoved,
  computeSceneCamera,
  normalizeBearing,
  readMapPose,
  sameCameraPose,
} from "../src/map-camera.js";

const pose: CameraPose = {
  bearing: 18,
  center: [-117.8, 49.1],
  pitch: 42,
  position: [-117.81, 49.11, 1_250],
  targetAltitudeM: 900,
  verticalFovDeg: 37,
  zoom: 12,
};

describe("normalizeBearing", () => {
  it("wraps bearings cleanly into (-180, 180]", () => {
    expect(normalizeBearing(0)).toBe(0);
    expect(normalizeBearing(180)).toBe(180);
    expect(normalizeBearing(181)).toBe(-179);
    expect(normalizeBearing(360)).toBe(0);
    expect(normalizeBearing(-180)).toBe(180);
    expect(normalizeBearing(-270)).toBe(90);
    expect(normalizeBearing(540)).toBe(180);
  });
});

describe("cameraViewMoved", () => {
  const view: CameraView = {
    bearingDeg: 359.95,
    pitchDeg: 88,
    rollDeg: 0,
    lookBearingOffsetDeg: 0.1,
    lookPitchDeg: 88,
    verticalFovDeg: 78,
  };

  it("reports meaningful turns across north and stays quiet otherwise", () => {
    expect(cameraViewMoved(view, null)).toBe(true);
    expect(cameraViewMoved({ ...view, bearingDeg: 0.05, rollDeg: 0.1 }, view)).toBe(false);
    expect(cameraViewMoved({ ...view, bearingDeg: 0.2 }, view)).toBe(true);
  });

  it("always reports the head coming back to centre", () => {
    expect(cameraViewMoved({ ...view, lookBearingOffsetDeg: 0 }, view)).toBe(true);
  });
});

describe("sameCameraPose", () => {
  it("treats sub-pixel camera drift as the same pose", () => {
    expect(
      sameCameraPose(
        { ...pose, center: [pose.center[0] + 1e-8, pose.center[1]], zoom: pose.zoom! + 1e-8 },
        pose,
      ),
    ).toBe(true);
  });

  it("detects a meaningful view or position change", () => {
    expect(sameCameraPose({ ...pose, bearing: pose.bearing + 0.1 }, pose)).toBe(false);
    expect(
      sameCameraPose({ ...pose, position: [pose.position![0], pose.position![1], 1_251] }, pose),
    ).toBe(false);
    expect(sameCameraPose(pose, null)).toBe(false);
  });
});

describe("computeSceneCamera, readMapPose, and applyMapPose", () => {
  function fakeMap() {
    let center = { lng: -117.5, lat: 49.3 };
    let zoom = 11;
    let bearing = 0;
    let pitch = 55;
    let fov = 36.87;
    let maxPitch = 85;
    const jumpTo = vi.fn((opts: Record<string, unknown>) => {
      if (Array.isArray(opts.center)) {
        center = { lng: opts.center[0] as number, lat: opts.center[1] as number };
      }
      if (typeof opts.zoom === "number") zoom = opts.zoom;
      if (typeof opts.bearing === "number") bearing = opts.bearing;
      if (typeof opts.pitch === "number") pitch = opts.pitch;
    });
    const map = {
      getCenter: () => ({ ...center }),
      getZoom: () => zoom,
      getBearing: () => bearing,
      getPitch: () => pitch,
      getMaxPitch: () => maxPitch,
      setMaxPitch: (next: number) => {
        maxPitch = next;
      },
      getVerticalFieldOfView: () => fov,
      setVerticalFieldOfView: (next: number) => {
        fov = next;
      },
      getCenterElevation: () => 800,
      getCanvas: () => ({ clientWidth: 1280, clientHeight: 720 }),
      queryTerrainElevation: () => 750,
      calculateCameraOptionsFromCameraLngLatAltRotation: (
        _camera: [number, number],
        _altitude: number,
        toBearing: number,
        toPitch: number,
      ) => ({
        center: [center.lng, center.lat],
        zoom: 12,
        bearing: toBearing,
        pitch: toPitch,
        roll: undefined,
      }),
      calculateCameraOptionsFromTo,
      jumpTo,
    };
    return { map: map as unknown as MapLibreMap, jumpTo };
  }

  // MapLibre's pitch solve, with the ground distance rounded separately from the
  // full distance as Safari's Math.hypot does, so a level gaze can exceed one.
  const calculateCameraOptionsFromTo = vi.fn(
    (
      from: { lng: number; lat: number },
      altitudeFrom: number,
      to: { lng: number; lat: number },
      altitudeTo: number,
    ) => {
      const metres = 111_320;
      const dx = (to.lng - from.lng) * metres * Math.cos((from.lat * Math.PI) / 180);
      const dy = (to.lat - from.lat) * metres;
      const dz = altitudeTo - altitudeFrom;
      const ground = Math.sqrt(dx * dx + dy * dy);
      const off = (Math.acos(ground / Math.hypot(dx, dy, dz)) * 180) / Math.PI;
      return {
        center: to,
        elevation: altitudeTo,
        zoom: 12,
        bearing: (Math.atan2(dx, dy) * 180) / Math.PI,
        pitch: dz > 0 ? 90 + off : 90 - off,
        roll: undefined,
      };
    },
  );

  function gaze(bearing: number, dropM: number): CameraPose {
    const radians = (bearing * Math.PI) / 180;
    return {
      center: [
        -117.5 + (8 * Math.sin(radians)) / (111_320 * Math.cos((49.3 * Math.PI) / 180)),
        49.3 + (8 * Math.cos(radians)) / 111_320,
      ],
      targetAltitudeM: 1_500 - dropM,
      position: [-117.5, 49.3, 1_500],
      bearing,
      pitch: 90,
      groundClearanceM: 1,
      clampTargetToGround: false,
    };
  }

  it("holds the camera altitude through a level gaze on every bearing", () => {
    const { map } = fakeMap();
    for (let bearing = 0; bearing < 360; bearing += 0.5) {
      for (const drop of [0, 1e-9, -1e-9]) {
        const applied = applyMapPose(map, gaze(bearing, drop));
        expect(applied?.position?.[2]).toBe(1_500);
        expect(Math.abs(applied!.pitch - 90)).toBeLessThan(0.05);
      }
    }
  });

  it("crosses the horizon without a visible step", () => {
    const { map } = fakeMap();
    let previous = applyMapPose(map, gaze(40, 0.02))!.pitch;
    for (let drop = 0.019; drop > -0.02; drop -= 0.001) {
      const { pitch } = applyMapPose(map, gaze(40, drop))!;
      expect(Math.abs(pitch - previous)).toBeLessThan(0.05);
      previous = pitch;
    }
  });

  it("lifts the target onto terrain unless the pose lets it sit underground", () => {
    const { map } = fakeMap();
    const low = { ...gaze(40, 5), position: [-117.5, 49.3, 752] as [number, number, number] };
    const underground = { ...low, targetAltitudeM: 747 };
    calculateCameraOptionsFromTo.mockClear();
    applyMapPose(map, underground);
    applyMapPose(map, { ...underground, clampTargetToGround: undefined });
    expect(calculateCameraOptionsFromTo.mock.calls.map((call) => call[3])).toEqual([747, 750]);
  });

  it("keeps the gaze direction when the ground lifts the pilot's eyes", () => {
    const { map } = fakeMap();
    const sunk = { ...gaze(40, 0), position: [-117.5, 49.3, 740] as [number, number, number] };
    calculateCameraOptionsFromTo.mockClear();
    applyMapPose(map, { ...sunk, targetAltitudeM: 737 });
    const [, altitudeFrom, , altitudeTo] = calculateCameraOptionsFromTo.mock.calls[0];
    expect(altitudeFrom).toBe(751);
    expect(altitudeTo).toBe(748);
  });

  it("lets a rotation pose pitch as far as the map allows", () => {
    const { map } = fakeMap();
    map.setMaxPitch(160);
    const applied = applyMapPose(map, { ...gaze(40, 0), targetAltitudeM: undefined, pitch: 130 });
    expect(applied!.pitch).toBe(130);
  });

  it("reads and applies free camera poses with normalized bearings and clamped pitch", () => {
    const { map, jumpTo } = fakeMap();
    expect(readMapPose(map)).toEqual({
      center: [-117.5, 49.3],
      bearing: 0,
      pitch: 55,
      verticalFovDeg: 36.87,
      zoom: 11,
    });
    const applied = applyMapPose(map, {
      center: [-112.0, 52.5],
      bearing: 270,
      pitch: 95,
      zoom: 10,
    });
    expect(applied).not.toBeNull();
    expect(jumpTo).toHaveBeenCalledWith({
      center: [-112.0, 52.5],
      bearing: -90,
      pitch: 85,
      zoom: 10,
    });
  });

  it("projects center point to screen origin and computes positive pixels-per-metre", () => {
    const { map } = fakeMap();
    const cam = computeSceneCamera(map);
    expect(cam.viewportWidth).toBe(1280);
    expect(cam.viewportHeight).toBe(720);
    const projected = cam.project([-117.5, 49.3, 800]);
    expect(projected).not.toBeNull();
    expect(projected![0]).toBeCloseTo(0, 5);
    expect(projected![1]).toBeCloseTo(0, 5);
    expect(cam.pixelsPerMetreAt([-117.5, 49.3, 800])).toBeGreaterThan(0);

    const empty = computeSceneCamera(null);
    expect(empty.pixelsPerMetreAt([-117.5, 49.3, 800])).toBe(0);
    expect(empty.project([-117.5, 49.3, 800])).toBeNull();
  });
});
