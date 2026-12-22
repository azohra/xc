import { degreesToRadians, kmhToMps, radiansToDegrees } from "@azohra/meteo.core";

/** 3D vector in body frame (+x forward, +y left, +z up) or local ENU metres. */
export type Vector = [number, number, number];

/** A body-frame point turned onto local ENU metres (east, north, up) of the
 *  pilot, matching 3D glider mesh orientation conventions. */
export function bodyToLocal(point: Vector, headingDeg: number, bank: number, pitch = 0): Vector {
  const pitchRad = degreesToRadians(-pitch);
  const yawRad = degreesToRadians(90 - headingDeg);
  const rollRad = degreesToRadians(bank);
  const sp = Math.sin(pitchRad);
  const cp = Math.cos(pitchRad);
  const sw = Math.sin(yawRad);
  const cw = Math.cos(yawRad);
  const sr = Math.sin(rollRad);
  const cr = Math.cos(rollRad);
  const [px, py, pz] = point;
  return [
    px * (cw * cp) + py * (-sw * cr + cw * sp * sr) + pz * (sw * sr + cw * sp * cr),
    px * (sw * cp) + py * (cw * cr + sw * sp * sr) + pz * (-cw * sr + sw * sp * cr),
    px * -sp + py * (cp * sr) + pz * (cp * cr),
  ];
}

/** Bank angle for a coordinated turn, degrees: atan(v * omega / g), positive for a right turn. */
export function bankDeg(speedKmh: number, turnRateDegS: number): number {
  const bank = Math.atan((kmhToMps(speedKmh) * degreesToRadians(turnRateDegS)) / 9.81);
  return Math.max(-55, Math.min(55, radiansToDegrees(bank)));
}

/** Climb/glide pitch angle in degrees: positive pitches nose up in lift. */
export function pitchDeg(varioMs: number, speedKmh: number): number {
  const forwardMs = Math.max(4, speedKmh / 3.6);
  const raw = radiansToDegrees(Math.atan2(varioMs, forwardMs)) * 0.7;
  return Math.max(-14, Math.min(14, raw));
}

/** [pitch, yaw, roll] orientation tuple for a glider on a compass heading. */
export function gliderOrientation(
  headingDeg: number,
  bank: number,
  pitch = 0,
): [number, number, number] {
  return [pitch === 0 ? 0 : -pitch, 90 - headingDeg, bank];
}
