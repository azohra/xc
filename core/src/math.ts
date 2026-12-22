import { normalizeDegrees } from "@azohra/meteo.core";

export function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

// The EPSILON nudge keeps values sitting exactly on a half (0.05 at one
// digit) from rounding down through float error.
export function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function lerp(first: number, second: number, ratio: number): number {
  return first + (second - first) * ratio;
}

/** Shortest-arc angular interpolation between two compass bearings, returning [0, 360). */
export function lerpAngleDeg(fromDeg: number, toDeg: number, ratio: number): number {
  const delta = ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
  return normalizeDegrees(fromDeg + delta * ratio);
}
