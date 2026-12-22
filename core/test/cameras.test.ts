import { normalizeDegrees } from "@azohra/meteo.core";
import { describe, expect, it } from "vitest";
import {
  cameraOverlayScale,
  cameraScaleForWheel,
  createCameraController,
  destinationPoint,
  smoothTowards,
} from "../src/cameras.js";
import { haversineDistanceKm, shortestArcDelta } from "../src/geo.js";
import { bankDeg } from "../src/kinematics.js";
import type { CameraPose, PilotFrame } from "../src/types.js";

function frame(overrides: Partial<PilotFrame> = {}): PilotFrame {
  return {
    lngLat: [-117.4, 49],
    altitudeM: 1500,
    headingDeg: 0,
    speedKmh: 35,
    varioMs: 0,
    turnRateDegS: 0,
    airborne: true,
    trackFraction: 0.5,
    ...overrides,
  };
}

const basePose: CameraPose = { center: [-117.41, 49.01], bearing: 30, pitch: 20, zoom: 12 };

function metersBetween(first: [number, number], second: [number, number]) {
  return (
    haversineDistanceKm(
      { longitude: first[0], latitude: first[1] },
      { longitude: second[0], latitude: second[1] },
    ) * 1000
  );
}

describe("camera helpers", () => {
  it("converges smoothly without overshoot and scales wheel zoom invertibly", () => {
    let value = 0;
    for (let step = 0; step < 100; step += 1) {
      const next = smoothTowards(value, 10, 0.05, 0.35);
      expect(next).toBeGreaterThan(value);
      expect(next).toBeLessThanOrEqual(10);
      value = next;
    }
    expect(value).toBeCloseTo(10, 4);

    expect(cameraScaleForWheel(0)).toBe(1);
    expect(cameraScaleForWheel(100) * cameraScaleForWheel(-100)).toBeCloseTo(1, 8);
    expect(cameraScaleForWheel(20, 1)).toBeCloseTo(cameraScaleForWheel(160), 8);
  });

  it("moves destinationPoint along the requested bearing and distance", () => {
    const east = destinationPoint([-117.4, 49], 90, 500);
    expect(metersBetween([-117.4, 49], east)).toBeCloseTo(500, 0);
    expect(east[1]).toBeCloseTo(49, 8);
    const north = destinationPoint([-117.4, 49], 0, 500);
    expect(metersBetween([-117.4, 49], north)).toBeCloseTo(500, 0);
    expect(north[0]).toBeCloseTo(-117.4, 8);
  });

  it("scales overlays down in FPV relative to orbit", () => {
    const target = frame({ headingDeg: 90 });
    const orbit = createCameraController("orbit", { reducedMotion: true });
    orbit.reset(basePose, target);
    const orbitScale = cameraOverlayScale(orbit.update(target, 0.05, basePose)!, target);

    const fpv = createCameraController("fpv");
    fpv.reset(basePose, target);
    const fpvScale = cameraOverlayScale(fpv.update(target, 0.05, basePose)!, target);

    expect(orbitScale).toBeCloseTo(1, 3);
    expect(fpvScale).toBeGreaterThan(0);
    expect(fpvScale).toBeLessThan(0.5);
  });
});

describe("free camera", () => {
  it("always yields to user gestures", () => {
    const controller = createCameraController("free");
    controller.reset(basePose);
    expect(controller.update(frame(), 0.05, basePose)).toBeNull();
  });
});

describe("orbit camera", () => {
  it("tracks a fast-moving pilot without lagging behind and orbits above target", () => {
    const controller = createCameraController("orbit");
    controller.reset(basePose);
    const stepDeg = (0.05 * 110) / 111_320;
    let pose: CameraPose | null = null;
    let target = frame({ altitudeM: 2400 });
    for (let step = 0; step < 200; step += 1) {
      target = frame({ altitudeM: 2400, lngLat: [-117.4, 49 + stepDeg * step] });
      pose = controller.update(target, 0.05, basePose);
    }
    expect(metersBetween(pose!.center, target.lngLat)).toBeLessThan(3);
    expect(pose!.position![2]).toBeGreaterThan(target.altitudeM);
    expect(
      metersBetween([pose!.position![0], pose!.position![1]], [pose!.center[0], pose!.center[1]]),
    ).toBeGreaterThan(100);
  });

  it("holds bearing under reduced motion and drifts smoothly otherwise", () => {
    const still = createCameraController("orbit", { reducedMotion: true });
    still.reset(basePose);
    let pose: CameraPose | null = null;
    for (let step = 0; step < 40; step += 1) pose = still.update(frame(), 0.1, basePose);
    expect(normalizeDegrees(pose!.bearing)).toBeCloseTo(basePose.bearing, 5);

    const drifting = createCameraController("orbit");
    drifting.reset({ ...basePose, bearing: 175 });
    let drifted: CameraPose | null = null;
    for (let step = 0; step < 40; step += 1) drifted = drifting.update(frame(), 0.1, basePose);
    expect(drifted!.bearing).toBeGreaterThan(175 + 360);
  });

  it("preserves manual distance and orientation through a seek reset", () => {
    const controller = createCameraController("orbit");
    const first = frame();
    controller.reset(basePose, first);
    controller.scale!(0.5);
    controller.rotate!(35, 8);
    const beforeSeek = controller.update(first, 0.05, basePose)!;
    const radiusBefore = metersBetween(
      [beforeSeek.position![0], beforeSeek.position![1]],
      [beforeSeek.center[0], beforeSeek.center[1]],
    );

    const jumped = frame({ lngLat: [-116.8, 49.6], altitudeM: 2600, headingDeg: 180 });
    controller.reset(beforeSeek, jumped);
    const afterSeek = controller.update(jumped, 0.016, beforeSeek)!;
    expect(metersBetween(afterSeek.center, jumped.lngLat)).toBeLessThan(1);
    expect(
      metersBetween(
        [afterSeek.position![0], afterSeek.position![1]],
        [afterSeek.center[0], afterSeek.center[1]],
      ),
    ).toBeCloseTo(radiusBefore, 0);
    expect(afterSeek.pitch).toBeCloseTo(beforeSeek.pitch, 6);
    expect(afterSeek.bearing).toBeCloseTo(beforeSeek.bearing, 6);
  });
});

describe("fpv camera", () => {
  it("positions near the pilot looking ahead along heading and banks in the turn direction", () => {
    const controller = createCameraController("fpv");
    const level = frame({ headingDeg: 90 });
    controller.reset(basePose, level);
    const pose = controller.update(level, 0.05, basePose)!;

    expect(metersBetween([pose.position![0], pose.position![1]], level.lngLat)).toBeLessThan(2);
    expect(pose.position![2]).toBeGreaterThan(level.altitudeM);
    expect(normalizeDegrees(pose.bearing)).toBeCloseTo(90, 5);
    expect(pose.roll).toBeCloseTo(0, 6);

    const turning = frame({ headingDeg: 40, turnRateDegS: 18 });
    controller.reset(basePose, turning);
    const rightTurn = controller.update(turning, 0.05, basePose)!;
    const expectedBank = bankDeg(turning.speedKmh, turning.turnRateDegS);
    expect(rightTurn.roll).toBeCloseTo(expectedBank, 0);
    expect(Math.abs(shortestArcDelta(40, rightTurn.bearing))).toBeLessThan(1);

    const leftTurn = controller.update(
      frame({ headingDeg: 40, turnRateDegS: -18 }),
      0.05,
      basePose,
    )!;
    expect(leftTurn.roll).toBeCloseTo(-expectedBank, 0);
  });

  it("keeps bearing unwrapped across north and preserves manual look/zoom across seek", () => {
    const controller = createCameraController("fpv");
    controller.reset(basePose, frame({ headingDeg: 365 }));
    expect(controller.update(frame({ headingDeg: 365 }), 0.05, basePose)!.bearing).toBeCloseTo(
      365,
      6,
    );

    controller.reset(basePose, frame({ headingDeg: 45 }));
    controller.scale!(0.5);
    controller.rotate!(30, -12);

    const jumped = frame({ lngLat: [-116.7, 49.5], altitudeM: 2800, headingDeg: 160 });
    controller.reset(basePose, jumped);
    const pose = controller.update(jumped, 0.016, basePose)!;
    expect(pose.bearing).toBeCloseTo(190, 6);

    const baselineController = createCameraController("fpv");
    baselineController.reset(basePose, jumped);
    const baseline = baselineController.update(jumped, 0.016, basePose)!;
    expect(pose.pitch).toBeCloseTo(baseline.pitch - 12, 6);
    expect(pose.verticalFovDeg).toBeLessThan(baseline.verticalFovDeg!);
  });

  it("places eyes at forward visor eye-line above the harness clear of the chest", () => {
    const controller = createCameraController("fpv");
    const level = frame({ headingDeg: 90 });
    controller.reset(basePose, level);
    const pose = controller.update(level, 0.05, basePose)!;

    expect(pose.position![2] - level.altitudeM).toBeCloseTo(0.8, 4);
    expect(metersBetween([pose.position![0], pose.position![1]], level.lngLat)).toBeLessThan(0.5);
    expect(pose.pitch).toBeCloseTo(88, 4);
  });

  it("holds a calm level overlook in fpv and pauses orbit drift when the pilot is grounded", () => {
    const grounded = frame({ airborne: false, headingDeg: 110, turnRateDegS: 25, varioMs: 3.5 });

    const fpv = createCameraController("fpv");
    const fpvPose = fpv.update(grounded, 0.05, basePose)!;
    expect(fpvPose.roll).toBe(0);
    expect(fpvPose.groundClearanceM).toBeGreaterThanOrEqual(30);
    expect(fpvPose.position![2]).toBeGreaterThan(grounded.altitudeM + 20);
    expect(fpvPose.verticalFovDeg).toBeLessThanOrEqual(60);

    const orbit = createCameraController("orbit");
    orbit.reset({ ...basePose, bearing: 120 }, grounded);
    const first = orbit.update(grounded, 0.1, basePose)!;
    const later = orbit.update(grounded, 1.0, first)!;
    expect(later.bearing).toBeCloseTo(first.bearing, 6);
  });
});

describe("chase camera", () => {
  it("trails behind heading on straight glide and decouples smoothly while circling", () => {
    const controller = createCameraController("chase", { reducedMotion: true });
    const eastbound = frame({ headingDeg: 90, altitudeM: 2100 });
    controller.reset(basePose, eastbound);
    let pose = controller.update(eastbound, 0.1, basePose, { circling: false })!;
    for (let step = 0; step < 30; step += 1) {
      pose = controller.update(eastbound, 0.1, pose, { circling: false })!;
    }
    expect(normalizeDegrees(pose.bearing)).toBeCloseTo(90, 1);
    expect(pose.position![0]).toBeLessThan(eastbound.lngLat[0]);
    expect(pose.position![2]).toBeGreaterThan(eastbound.altitudeM);

    const lockedBearing = pose.bearing;
    for (let step = 0; step < 36; step += 1) {
      const spinning = frame({ headingDeg: (90 + step * 15) % 360, altitudeM: 2100 + step * 2 });
      pose = controller.update(spinning, 0.25, pose, { circling: true })!;
    }
    expect(pose.bearing).toBeCloseTo(lockedBearing, 4);
  });

  it("pans gently while circling when motion is enabled and preserves manual offset", () => {
    const controller = createCameraController("chase");
    const target = frame({ headingDeg: 180 });
    controller.reset(basePose, target);
    controller.rotate!(25, -8);
    controller.scale!(0.5);
    const startPose = controller.update(target, 0.05, basePose, { circling: true })!;
    let later = startPose;
    for (let step = 0; step < 20; step += 1) {
      const spinning = frame({ headingDeg: (180 + step * 24) % 360 });
      later = controller.update(spinning, 0.1, later, { circling: true })!;
    }
    expect(later.bearing - startPose.bearing).toBeGreaterThan(4);
    expect(later.bearing - startPose.bearing).toBeLessThan(10);
  });
});

describe("top camera", () => {
  it("yields to native map gestures in 2D tactical overview", () => {
    const controller = createCameraController("top");
    controller.reset(basePose);
    expect(controller.update(frame(), 0.05, basePose)).toBeNull();
  });
});
