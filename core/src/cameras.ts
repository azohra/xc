import { degreesToRadians, radiansToDegrees } from "@azohra/meteo.core";
import { destinationPoint, KM_PER_DEGREE_LATITUDE, shortestArcDelta } from "./geo.js";
import { bankDeg, bodyToLocal, pitchDeg, type Vector } from "./kinematics.js";
import { clamp } from "./math.js";
import type { CameraPose, PilotFrame, ReplayCameraMode } from "./types.js";

export { destinationPoint };

export type CameraUpdateContext = {
  /** Whether the followed pilot is currently circling in a thermal. */
  circling?: boolean;
};

export type CameraController = {
  mode: ReplayCameraMode;
  // dtSeconds since last update; target is the followed pilot's frame; current is
  // the map's live pose (so mode switches start from where the user left the map).
  // Returns null when the controller yields to user gestures (mode "free" / "top").
  update(
    target: PilotFrame,
    dtSeconds: number,
    current: CameraPose,
    context?: CameraUpdateContext,
  ): CameraPose | null;
  // Re-seed smoothing state from the current map pose (call on mode switch /
  // follow-target switch / seek).
  reset(current: CameraPose, target?: PilotFrame): void;
  // Tracking-camera zoom (>1 widens the view). Absent where native map zoom
  // already works (free / top).
  scale?(factor: number): void;
  // Pointer drag while tracking: horizontal degrees orbit/look around the
  // pilot; vertical degrees pitch the camera without leaving the mode.
  rotate?(deltaBearingDeg: number, deltaPitchDeg: number): void;
};

const ORBIT_CENTER_TAU_S = 0.6;
const ORBIT_BEARING_RATE_DEG_S = 2.5;
const ORBIT_RADIUS_M = 700;
const ORBIT_RADIUS_MIN_M = 40;
const ORBIT_RADIUS_MAX_M = 4000;
const ORBIT_PITCH_DEG = radiansToDegrees(Math.atan2(ORBIT_RADIUS_M, ORBIT_RADIUS_M / 2));
const ORBIT_PITCH_MIN_DEG = 25;
const ORBIT_PITCH_MAX_DEG = 80;

// Chase camera: trails behind and above the glider along course over ground,
// decoupling into a steady slow pan whenever the pilot circles in a thermal so
// the horizon never spins dizzily.
const CHASE_CENTER_TAU_S = 0.45;
const CHASE_HEADING_TAU_S = 0.9;
const CHASE_THERMAL_PAN_DEG_S = 3;
const CHASE_RADIUS_M = 280;
const CHASE_RADIUS_MIN_M = 40;
const CHASE_RADIUS_MAX_M = 3000;
const CHASE_PITCH_DEFAULT_DEG = 68;
const CHASE_PITCH_MIN_DEG = 25;
const CHASE_PITCH_MAX_DEG = 82;

// The pilot's eyes in the glider's body frame (+x forward, +y left, +z up,
// metres from the harness point the track records).
const PILOT_EYES: Vector = [-0.24, 0, 0.8];
const PILOT_LOOK_AHEAD_M = 5;
const PILOT_GROUND_CLEARANCE_M = 1;
const PILOT_LOOK_BEARING_MAX_DEG = 150;
const PILOT_PITCH_DEFAULT_DEG = 88;
const PILOT_PITCH_MIN_DEG = 40;
export const PILOT_PITCH_MAX_DEG = 130;
const PILOT_FOV_DEFAULT_DEG = 90;
const PILOT_FOV_MIN_DEG = 30;
const PILOT_FOV_MAX_DEG = 100;
const WHEEL_SCALE_RATE = 0.0015;

// Critically-damped exponential approach: frame-rate independent for a given tau.
export function smoothTowards(
  current: number,
  target: number,
  dtSeconds: number,
  tauSeconds: number,
): number {
  return current + (target - current) * (1 - Math.exp(-dtSeconds / tauSeconds));
}

export function cameraScaleForWheel(deltaY: number, deltaMode = 0): number {
  const pixelDelta = deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? 300 : 1);
  return Math.exp(clamp(pixelDelta, -160, 160) * WHEEL_SCALE_RATE);
}

// Scales logical billboard pixels by relative camera depth so markers between
// the look-at plane and a position camera stay legible.
export function cameraOverlayScale(pose: CameraPose, target: PilotFrame): number {
  if (!pose.position || pose.targetAltitudeM === undefined) return 1;
  const [cameraLng, cameraLat, cameraAltitudeM] = pose.position;
  const metersPerLngDegree = KM_PER_DEGREE_LATITUDE * 1000 * Math.cos(degreesToRadians(cameraLat));
  const vectorTo = (lngLat: [number, number], altitudeM: number) => [
    (lngLat[0] - cameraLng) * metersPerLngDegree,
    (lngLat[1] - cameraLat) * KM_PER_DEGREE_LATITUDE * 1000,
    altitudeM - cameraAltitudeM,
  ];
  const look = vectorTo(pose.center, pose.targetAltitudeM);
  const marker = vectorTo(target.lngLat, target.altitudeM);
  const lookDistanceSquared = look[0] ** 2 + look[1] ** 2 + look[2] ** 2;
  if (lookDistanceSquared <= 0) return 1;
  const relativeDepth =
    (marker[0] * look[0] + marker[1] * look[1] + marker[2] * look[2]) / lookDistanceSquared;
  return clamp(relativeDepth, 0.18, 2);
}

// Exponential pursuit of a moving target settles v*tau behind it — aiming at
// target + v*tau keeps damping while landing steady state right on the pilot.
function createTargetLead(tauSeconds: number) {
  let previous: { lngLat: [number, number]; altitudeM: number } | null = null;
  return {
    reset() {
      previous = null;
    },
    lead(target: PilotFrame, dtSeconds: number): { lngLat: [number, number]; altitudeM: number } {
      const current = {
        lngLat: [target.lngLat[0], target.lngLat[1]] as [number, number],
        altitudeM: target.altitudeM,
      };
      if (!previous || dtSeconds <= 0) {
        previous = current;
        return current;
      }
      const led = {
        lngLat: [
          current.lngLat[0] + ((current.lngLat[0] - previous.lngLat[0]) / dtSeconds) * tauSeconds,
          current.lngLat[1] + ((current.lngLat[1] - previous.lngLat[1]) / dtSeconds) * tauSeconds,
        ] as [number, number],
        altitudeM:
          current.altitudeM + ((current.altitudeM - previous.altitudeM) / dtSeconds) * tauSeconds,
      };
      previous = current;
      return led;
    },
  };
}

export function createCameraController(
  mode: ReplayCameraMode,
  options: { reducedMotion?: boolean } = {},
): CameraController {
  if (mode === "chase") {
    return chaseController(options.reducedMotion ? 0 : CHASE_THERMAL_PAN_DEG_S);
  }
  if (mode === "orbit") {
    return orbitController(options.reducedMotion ? 0 : ORBIT_BEARING_RATE_DEG_S);
  }
  if (mode === "fpv") return fpvController();
  return { mode, update: () => null, reset: () => {} };
}

function chaseController(thermalPanDegS: number): CameraController {
  let focus: [number, number, number] | null = null;
  let chaseBearing: number | null = null;
  let userBearingOffset = 0;
  let radius = CHASE_RADIUS_M;
  let pitch = CHASE_PITCH_DEFAULT_DEG;
  const tracker = createTargetLead(CHASE_CENTER_TAU_S);
  return {
    mode: "chase",
    reset(current, target) {
      focus = target ? [target.lngLat[0], target.lngLat[1], target.altitudeM] : null;
      if (target) {
        chaseBearing =
          chaseBearing === null
            ? target.headingDeg
            : chaseBearing + shortestArcDelta(chaseBearing, target.headingDeg);
      } else {
        chaseBearing ??= current.bearing;
      }
      tracker.reset();
    },
    scale(factor) {
      radius = clamp(radius * factor, CHASE_RADIUS_MIN_M, CHASE_RADIUS_MAX_M);
    },
    rotate(deltaBearingDeg, deltaPitchDeg) {
      userBearingOffset += deltaBearingDeg;
      pitch = clamp(pitch + deltaPitchDeg, CHASE_PITCH_MIN_DEG, CHASE_PITCH_MAX_DEG);
    },
    update(target, dtSeconds, current, context) {
      focus ??= [current.center[0], current.center[1], target.altitudeM];
      chaseBearing ??= target.headingDeg;
      const aim = target.airborne
        ? tracker.lead(target, dtSeconds)
        : { lngLat: target.lngLat, altitudeM: target.altitudeM };
      focus = smoothTriple(
        focus,
        [aim.lngLat[0], aim.lngLat[1], aim.altitudeM],
        dtSeconds,
        CHASE_CENTER_TAU_S,
      );
      if (target.airborne) {
        if (context?.circling) {
          chaseBearing += thermalPanDegS * dtSeconds;
        } else {
          const targetBearing = chaseBearing + shortestArcDelta(chaseBearing, target.headingDeg);
          chaseBearing = smoothTowards(chaseBearing, targetBearing, dtSeconds, CHASE_HEADING_TAU_S);
        }
      }
      const lookBearing = chaseBearing + userBearingOffset;
      const behindBearing = lookBearing + 180;
      const above = radius / Math.tan(degreesToRadians(pitch));
      const camera = destinationPoint([focus[0], focus[1]], behindBearing, radius);
      return {
        center: [focus[0], focus[1]],
        targetAltitudeM: focus[2],
        position: [camera[0], camera[1], focus[2] + above],
        bearing: lookBearing,
        pitch,
      };
    },
  };
}

function orbitController(bearingRateDegS: number): CameraController {
  let focus: [number, number, number] | null = null;
  let drift: number | null = null;
  let radius = ORBIT_RADIUS_M;
  let pitch = ORBIT_PITCH_DEG;
  let autoDrift = true;
  const tracker = createTargetLead(ORBIT_CENTER_TAU_S);
  return {
    mode: "orbit",
    reset(current, target) {
      focus = target ? [target.lngLat[0], target.lngLat[1], target.altitudeM] : null;
      drift ??= current.bearing + 180;
      if (current.pitch >= ORBIT_PITCH_MIN_DEG) {
        pitch = clamp(current.pitch, ORBIT_PITCH_MIN_DEG, ORBIT_PITCH_MAX_DEG);
      }
      tracker.reset();
    },
    scale(factor) {
      radius = clamp(radius * factor, ORBIT_RADIUS_MIN_M, ORBIT_RADIUS_MAX_M);
    },
    rotate(deltaBearingDeg, deltaPitchDeg) {
      drift = (drift ?? 0) + deltaBearingDeg;
      pitch = clamp(pitch + deltaPitchDeg, ORBIT_PITCH_MIN_DEG, ORBIT_PITCH_MAX_DEG);
      autoDrift = false;
    },
    update(target, dtSeconds, current) {
      focus ??= [current.center[0], current.center[1], target.altitudeM];
      drift ??= current.bearing + 180;
      const aim = target.airborne
        ? tracker.lead(target, dtSeconds)
        : { lngLat: target.lngLat, altitudeM: target.altitudeM };
      focus = smoothTriple(
        focus,
        [aim.lngLat[0], aim.lngLat[1], aim.altitudeM],
        dtSeconds,
        ORBIT_CENTER_TAU_S,
      );
      if (autoDrift && target.airborne) drift += bearingRateDegS * dtSeconds;
      const above = radius / Math.tan(degreesToRadians(pitch));
      const camera = destinationPoint([focus[0], focus[1]], drift, radius);
      return {
        center: [focus[0], focus[1]],
        targetAltitudeM: focus[2],
        position: [camera[0], camera[1], focus[2] + above],
        bearing: drift + 180,
        pitch,
      };
    },
  };
}

function fpvController(): CameraController {
  let lookBearingOffset = 0;
  let pitch = PILOT_PITCH_DEFAULT_DEG;
  let verticalFovDeg = PILOT_FOV_DEFAULT_DEG;
  return {
    mode: "fpv",
    reset() {},
    scale(factor) {
      const halfAngle = degreesToRadians(verticalFovDeg / 2);
      verticalFovDeg = clamp(
        radiansToDegrees(2 * Math.atan(Math.tan(halfAngle) * factor)),
        PILOT_FOV_MIN_DEG,
        PILOT_FOV_MAX_DEG,
      );
    },
    rotate(deltaBearingDeg, deltaPitchDeg) {
      lookBearingOffset = clamp(
        lookBearingOffset + deltaBearingDeg,
        -PILOT_LOOK_BEARING_MAX_DEG,
        PILOT_LOOK_BEARING_MAX_DEG,
      );
      pitch = clamp(pitch + deltaPitchDeg, PILOT_PITCH_MIN_DEG, PILOT_PITCH_MAX_DEG);
    },
    update(target) {
      if (!target.airborne) {
        const bearing = target.headingDeg + lookBearingOffset;
        const altitudeM = target.altitudeM + 35;
        const lookAt = destinationPoint(target.lngLat, bearing, 120);
        return {
          center: lookAt,
          targetAltitudeM: target.altitudeM,
          position: [target.lngLat[0], target.lngLat[1], altitudeM],
          bearing,
          pitch: 74,
          roll: 0,
          groundClearanceM: 35,
          verticalFovDeg: Math.min(verticalFovDeg, 60),
        };
      }
      const bank = bankDeg(target.speedKmh, target.turnRateDegS);
      const wingPitch = pitchDeg(target.varioMs, target.speedKmh);
      const [east, north, up] = bodyToLocal(PILOT_EYES, target.headingDeg, bank, wingPitch);
      const eyes = destinationPoint(destinationPoint(target.lngLat, 90, east), 0, north);
      const look = headLook(target.headingDeg, bank, wingPitch, lookBearingOffset, pitch);
      const lookAt = destinationPoint(
        eyes,
        look.bearing,
        PILOT_LOOK_AHEAD_M * Math.sin(degreesToRadians(look.pitch)),
      );
      const altitudeM = target.altitudeM + up;
      return {
        center: lookAt,
        targetAltitudeM: altitudeM - PILOT_LOOK_AHEAD_M * Math.cos(degreesToRadians(look.pitch)),
        position: [eyes[0], eyes[1], altitudeM],
        bearing: look.bearing,
        pitch: look.pitch,
        roll: look.roll,
        groundClearanceM: PILOT_GROUND_CLEARANCE_M,
        verticalFovDeg,
      };
    },
  };
}

function headLook(
  headingDeg: number,
  bank: number,
  wingPitch: number,
  lookRightDeg: number,
  pitchDegValue: number,
): { bearing: number; pitch: number; roll: number } {
  const yaw = degreesToRadians(lookRightDeg);
  const elevation = degreesToRadians(pitchDegValue - 90);
  const forward = bodyToLocal(
    [
      Math.cos(elevation) * Math.cos(yaw),
      -Math.cos(elevation) * Math.sin(yaw),
      Math.sin(elevation),
    ],
    headingDeg,
    bank,
    wingPitch,
  );
  const up = bodyToLocal(
    [
      -Math.sin(elevation) * Math.cos(yaw),
      Math.sin(elevation) * Math.sin(yaw),
      Math.cos(elevation),
    ],
    headingDeg,
    bank,
    wingPitch,
  );
  const compass = radiansToDegrees(Math.atan2(forward[0], forward[1]));
  const nominal = headingDeg + lookRightDeg;
  const level = normalize([
    -forward[2] * forward[0],
    -forward[2] * forward[1],
    1 - forward[2] * forward[2],
  ]);
  const right: Vector = [
    forward[1] * level[2] - forward[2] * level[1],
    forward[2] * level[0] - forward[0] * level[2],
    forward[0] * level[1] - forward[1] * level[0],
  ];
  return {
    bearing: nominal + shortestArcDelta(nominal, compass),
    pitch: 90 + radiansToDegrees(Math.asin(clamp(forward[2], -1, 1))),
    roll: radiansToDegrees(Math.atan2(dot(up, right), dot(up, level))),
  };
}

const dot = (first: Vector, second: Vector) =>
  first[0] * second[0] + first[1] * second[1] + first[2] * second[2];

function normalize(vector: Vector): Vector {
  const length = Math.hypot(...vector) || 1;
  return [vector[0] / length, vector[1] / length, vector[2] / length];
}

function smoothTriple(
  current: [number, number, number],
  target: [number, number, number],
  dtSeconds: number,
  tauSeconds: number,
): [number, number, number] {
  return [
    smoothTowards(current[0], target[0], dtSeconds, tauSeconds),
    smoothTowards(current[1], target[1], dtSeconds, tauSeconds),
    smoothTowards(current[2], target[2], dtSeconds, tauSeconds),
  ];
}
