import type { CameraPose } from "@azohra/xc.core";
import type { Map as MapLibreMap } from "maplibre-gl";
import { describe, expect, it, vi } from "vitest";
import {
  applyMapPose,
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
      getVerticalFieldOfView: () => fov,
      setVerticalFieldOfView: (next: number) => {
        fov = next;
      },
      getCenterElevation: () => 800,
      getCanvas: () => ({ clientWidth: 1280, clientHeight: 720 }),
      queryTerrainElevation: () => 750,
      calculateCameraOptionsFromCameraLngLatAltRotation: () => ({
        center: [center.lng, center.lat],
        zoom: 12,
        bearing: 18,
        pitch: 42,
        roll: undefined,
      }),
      calculateCameraOptionsFromTo: () => ({
        center: [center.lng, center.lat],
        zoom: 12,
        bearing: 18,
        pitch: 42,
        roll: undefined,
      }),
      jumpTo,
    };
    return { map: map as unknown as MapLibreMap, jumpTo };
  }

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
