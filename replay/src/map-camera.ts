import { degreesToRadians } from "@azohra/meteo.core";
import {
  METERS_PER_DEGREE_LATITUDE,
  clamp,
  type CameraPose,
  type SceneCamera,
} from "@azohra/xc.core";
import type { Map as MapLibreMap } from "maplibre-gl";

const POSITION_CAMERA_TERRAIN_CLEARANCE_M = 20;
const POSE_EPSILON = 1e-7;

/** Wraps an unwrapped camera controller bearing into MapLibre's (-180, 180] range. */
export function normalizeBearing(degrees: number): number {
  const wrapped = ((degrees % 360) + 360) % 360;
  return wrapped > 180 ? wrapped - 360 : wrapped;
}

export function readMapPose(map: MapLibreMap): CameraPose {
  const center = map.getCenter();
  return {
    center: [center.lng, center.lat],
    bearing: map.getBearing(),
    pitch: map.getPitch(),
    verticalFovDeg: map.getVerticalFieldOfView(),
    zoom: map.getZoom(),
  };
}

export function applyMapPose(map: MapLibreMap, pose: CameraPose): CameraPose | null {
  if (pose.position) {
    const [lng, lat, altitudeM] = pose.position;
    let altitude = altitudeM;
    const cameraGround = map.queryTerrainElevation([lng, lat]);
    if (cameraGround !== null) {
      altitude = Math.max(
        altitude,
        cameraGround + (pose.groundClearanceM ?? POSITION_CAMERA_TERRAIN_CLEARANCE_M),
      );
    }
    const cameraLngLat = map.getCenter();
    cameraLngLat.lng = lng;
    cameraLngLat.lat = lat;
    const targetLngLat = map.getCenter();
    targetLngLat.lng = pose.center[0];
    targetLngLat.lat = pose.center[1];
    let targetAltitude = pose.targetAltitudeM;
    const targetGround = map.queryTerrainElevation(targetLngLat);
    if (targetGround !== null && targetAltitude !== undefined) {
      targetAltitude = Math.max(targetAltitude, targetGround);
    }
    if (
      pose.verticalFovDeg !== undefined &&
      Math.abs(map.getVerticalFieldOfView() - pose.verticalFovDeg) > 0.001
    ) {
      map.setVerticalFieldOfView(pose.verticalFovDeg);
    }
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const cameraAltitude = altitude + attempt * 80;
      const calculated =
        pose.targetAltitudeM === undefined
          ? map.calculateCameraOptionsFromCameraLngLatAltRotation(
              [lng, lat],
              cameraAltitude,
              normalizeBearing(pose.bearing),
              clamp(pose.pitch, 0, 85),
            )
          : map.calculateCameraOptionsFromTo(
              cameraLngLat,
              cameraAltitude,
              targetLngLat,
              targetAltitude,
            );
      // MapLibre returns `roll: undefined`, which its own jumpTo would feed
      // into setRoll and NaN the transform; the pose always names one.
      const options = { ...calculated, roll: pose.roll ?? 0 };
      if (finiteCameraOptions(options)) {
        map.jumpTo(options);
        const appliedCenter = map.getCenter();
        return {
          ...pose,
          center: [appliedCenter.lng, appliedCenter.lat],
          targetAltitudeM: map.getCenterElevation(),
          position: [lng, lat, cameraAltitude],
          bearing: map.getBearing(),
          pitch: map.getPitch(),
          verticalFovDeg: map.getVerticalFieldOfView(),
          zoom: map.getZoom(),
        };
      }
    }
    return null;
  }
  if (
    !Number.isFinite(pose.center[0]) ||
    !Number.isFinite(pose.center[1]) ||
    !Number.isFinite(pose.bearing) ||
    !Number.isFinite(pose.pitch) ||
    (pose.zoom !== undefined && !Number.isFinite(pose.zoom))
  ) {
    return null;
  }
  map.jumpTo({
    center: pose.center,
    bearing: normalizeBearing(pose.bearing),
    pitch: clamp(pose.pitch, 0, 85),
    ...(pose.zoom === undefined ? {} : { zoom: pose.zoom }),
  });
  return pose;
}

function finiteCameraOptions(
  options: ReturnType<MapLibreMap["calculateCameraOptionsFromCameraLngLatAltRotation"]>,
): boolean {
  const center = options.center;
  const centerValues =
    center === undefined
      ? []
      : Array.isArray(center)
        ? center
        : [(center as { lng: number }).lng, (center as { lat: number }).lat];
  return [
    ...centerValues,
    options.zoom,
    options.bearing,
    options.pitch,
    options.roll,
    options.elevation,
  ].every((value) => value === undefined || Number.isFinite(value));
}

export function sameCameraPose(next: CameraPose, previous: CameraPose | null): boolean {
  if (!previous) return false;
  const near = (a: number | undefined, b: number | undefined) =>
    a === undefined || b === undefined ? a === b : Math.abs(a - b) < POSE_EPSILON;
  return (
    near(next.center[0], previous.center[0]) &&
    near(next.center[1], previous.center[1]) &&
    near(next.bearing, previous.bearing) &&
    near(next.pitch, previous.pitch) &&
    near(next.roll, previous.roll) &&
    near(next.verticalFovDeg, previous.verticalFovDeg) &&
    near(next.zoom, previous.zoom) &&
    near(next.targetAltitudeM, previous.targetAltitudeM) &&
    near(next.position?.[2], previous.position?.[2]) &&
    near(next.position?.[0], previous.position?.[0]) &&
    near(next.position?.[1], previous.position?.[1])
  );
}

/**
 * Exact 512 px Web Mercator 3D perspective camera projection matching MapLibre GL,
 * providing pixels-per-metre scaling and centred screen-space coordinates for
 * glider scaling and label decluttering.
 */
export function computeSceneCamera(map: MapLibreMap | null): SceneCamera {
  if (!map) return { pixelsPerMetreAt: () => 0, project: () => null };
  const centre = map.getCenter();
  const latitude = degreesToRadians(centre.lat);
  const atCentre = (512 * 2 ** map.getZoom()) / (40_075_016.686 * Math.cos(latitude));
  const fov = degreesToRadians(map.getVerticalFieldOfView());
  const focalPx = map.getCanvas().clientHeight / 2 / Math.tan(fov / 2);
  const back = focalPx / atCentre;
  const pitch = degreesToRadians(map.getPitch());
  const bearing = degreesToRadians(map.getBearing());
  const view = [
    Math.sin(bearing) * Math.sin(pitch),
    Math.cos(bearing) * Math.sin(pitch),
    -Math.cos(pitch),
  ];
  const right = [Math.cos(bearing), -Math.sin(bearing), 0];
  const up = [
    right[1] * view[2] - right[2] * view[1],
    right[2] * view[0] - right[0] * view[2],
    right[0] * view[1] - right[1] * view[0],
  ];
  const camera = [-view[0] * back, -view[1] * back, map.getCenterElevation() - view[2] * back];
  const east = METERS_PER_DEGREE_LATITUDE * Math.cos(latitude);
  const relative = ([longitude, latitude2, altitude]: [number, number, number]) => [
    (longitude - centre.lng) * east - camera[0],
    (latitude2 - centre.lat) * METERS_PER_DEGREE_LATITUDE - camera[1],
    altitude - camera[2],
  ];
  const along = (vector: number[], axis: number[]) =>
    vector[0] * axis[0] + vector[1] * axis[1] + vector[2] * axis[2];
  return {
    viewportWidth: map.getCanvas().clientWidth,
    viewportHeight: map.getCanvas().clientHeight,
    pixelsPerMetreAt: (position) => {
      const depth = along(relative(position), view);
      return depth > 1 ? focalPx / depth : Infinity;
    },
    project: (position) => {
      const vector = relative(position);
      const depth = along(vector, view);
      if (depth <= 1) return null;
      return [(focalPx * along(vector, right)) / depth, (-focalPx * along(vector, up)) / depth];
    },
  };
}
