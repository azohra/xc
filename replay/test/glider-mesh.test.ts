import { PILOT_EYES } from "@azohra/xc.core";
import { describe, expect, it } from "vitest";
import {
  bankDeg,
  bodyToLocal,
  canopyAccentMesh,
  canopyMesh,
  cockpitPodMesh,
  gliderOrientation,
  gliderSilhouette,
  pilotBodyMesh,
  pitchDeg,
  suspensionLines,
  type GliderMesh,
  type SuspensionLineRow,
} from "../src/glider-mesh.js";

function wellFormed(mesh: GliderMesh) {
  const vertexCount = mesh.positions.length / 3;
  expect(mesh.indices.length % 3).toBe(0);
  expect(mesh.normals.length).toBe(mesh.positions.length);
  expect(mesh.shades.length).toBe(mesh.positions.length);
  for (const index of mesh.indices) expect(index).toBeLessThan(vertexCount);
  for (let at = 0; at < mesh.normals.length; at += 3) {
    expect(Math.hypot(mesh.normals[at], mesh.normals[at + 1], mesh.normals[at + 2])).toBeCloseTo(
      1,
      5,
    );
  }
}

function vertices({ positions }: GliderMesh): number[][] {
  return Array.from({ length: positions.length / 3 }, (_, i) => [
    ...positions.subarray(i * 3, i * 3 + 3),
  ]);
}

function extent(points: number[][], axis: number): [number, number] {
  const values = points.map((point) => point[axis]);
  return [Math.min(...values), Math.max(...values)];
}

function centroids(mesh: GliderMesh): string[] {
  const points = vertices(mesh);
  return Array.from({ length: mesh.indices.length / 3 }, (_, i) =>
    [0, 1, 2]
      .map((axis) =>
        [0, 1, 2]
          .reduce((sum, corner) => sum + points[mesh.indices[i * 3 + corner]][axis], 0)
          .toFixed(4),
      )
      .join(),
  );
}

describe("glider meshes", () => {
  it("builds indexed triangles with unit normals for every part", () => {
    for (const mesh of [canopyMesh(), canopyAccentMesh(), cockpitPodMesh(), pilotBodyMesh()]) {
      wellFormed(mesh);
    }
    expect(gliderSilhouette().length).toBeGreaterThan(100);
  });

  it("spans about 9.4 m projected, about 7 m above the pilot", () => {
    const [right, left] = extent(gliderSilhouette(), 1);
    expect(left - right).toBeGreaterThan(9.3);
    expect(left - right).toBeLessThan(9.5);
    const [, top] = extent(vertices(canopyMesh()), 2);
    expect(top).toBeGreaterThan(7);
    expect(top).toBeLessThan(7.6);
  });

  it("covers the wing once: the canopy and accent panels share no triangle", () => {
    const main = new Set(centroids(canopyMesh()));
    expect(centroids(canopyAccentMesh()).filter((centroid) => main.has(centroid))).toEqual([]);
  });

  it("keeps cockpit parts out of the near plane from the pilot's eyes", () => {
    const nearest = Math.min(
      ...vertices(cockpitPodMesh()).map(([x, y, z]) =>
        Math.hypot(x - PILOT_EYES[0], y - PILOT_EYES[1], z - PILOT_EYES[2]),
      ),
    );
    // The far corner of the widest view (98 degrees) on a 21:9 screen, where a
    // part at a given distance has the least depth.
    const up = Math.tan((49 * Math.PI) / 180);
    expect(nearest / Math.hypot(1, up, (up * 21) / 9)).toBeGreaterThan(0.13);
  });

  it("puts the pilot's eyes inside the helmet that Pilot view leaves out", () => {
    const head = vertices(pilotBodyMesh()).filter(([, , z]) => z > 0.72);
    for (const axis of [0, 1, 2]) {
      const [low, high] = extent(head, axis);
      expect(PILOT_EYES[axis]).toBeGreaterThan(low);
      expect(PILOT_EYES[axis]).toBeLessThan(high);
    }
  });
});

describe("suspension lines", () => {
  const lines = suspensionLines();

  const key = (point: readonly number[]) => point.join();
  const feet = new Set(lines.map(({ from }) => key(from)));
  const heads = new Set(lines.map(({ to }) => key(to)));
  const leftMains = lines.filter((line) => line.stage === "main" && line.to[1] > 0);
  /** Mains leaving a riser or brake toggle, rather than continuing another line. */
  const rooted = (row: SuspensionLineRow) =>
    leftMains.filter((line) => line.row === row && !heads.has(key(line.from)));

  it("rigs a 2.5-liner: three A, three B, two C, one stabilo, and one brake main a side", () => {
    expect(rooted("a")).toHaveLength(3);
    expect(rooted("b")).toHaveLength(3);
    expect(rooted("c")).toHaveLength(2);
    expect(rooted("stabilo")).toHaveLength(1);
    expect(rooted("brake")).toHaveLength(1);
    for (const row of ["a", "b", "c"] as const) {
      expect(new Set(rooted(row).map(({ from }) => key(from))).size).toBe(1);
    }
  });

  it("runs a single brake line from the toggle, through the pulley, to its fork", () => {
    let [line] = rooted("brake");
    let next = [line];
    while (next.length === 1 && next[0].stage === "main") {
      [line] = next;
      next = lines.filter(({ from }) => key(from) === key(line.to));
    }
    expect(next.length).toBeGreaterThanOrEqual(2);
    expect(next.every(({ row, stage }) => row === "brake" && stage === "mid")).toBe(true);
  });

  it("joins every line to the one below it and mirrors both sides", () => {
    for (const { from, stage } of lines) {
      if (stage !== "main") expect(heads.has(key(from))).toBe(true);
    }
    for (const { to, stage } of lines) {
      if (stage !== "gallery") expect(feet.has(key(to))).toBe(true);
    }
    for (const { from, to } of lines) {
      const mirror = lines.some(
        (other) =>
          Math.hypot(other.to[0] - to[0], other.to[1] + to[1], other.to[2] - to[2]) < 1e-6 &&
          Math.hypot(other.from[0] - from[0], other.from[1] + from[1], other.from[2] - from[2]) <
            1e-6,
      );
      expect(mirror).toBe(true);
    }
  });

  it("leaves the wingtip on A, B, and the stabilo", () => {
    const reach = (row: SuspensionLineRow) =>
      Math.max(...lines.filter((line) => line.row === row).map(({ to }) => to[1]));
    expect(reach("c")).toBeLessThan(reach("a") - 0.5);
    expect(reach("c")).toBeLessThan(reach("b") - 0.5);
    expect(reach("stabilo")).toBeGreaterThan(reach("a"));
  });

  it("orders the rows from the leading edge back", () => {
    const rowX = (["a", "b", "c", "brake"] as const).map((row) => {
      const tops = lines.filter((line) => line.row === row && line.stage === "gallery");
      return tops.reduce((sum, { to }) => sum + to[0], 0) / tops.length;
    });
    expect(rowX).toEqual([...rowX].sort((a, b) => b - a));
  });
});

describe("glider pose", () => {
  it("banks into a coordinated turn with right turns positive and clamps extreme roll", () => {
    expect(bankDeg(36, 18)).toBeCloseTo(17.7, 0);
    expect(bankDeg(36, -18)).toBeCloseTo(-17.7, 0);
    expect(bankDeg(60, 90)).toBe(55);
  });

  it("points the nose along compass heading and maps body frame to local ENU", () => {
    expect(gliderOrientation(0, 0)).toEqual([0, 90, 0]);
    expect(gliderOrientation(90, 10)).toEqual([0, 0, 10]);

    const [east, north] = bodyToLocal([1, 0, 0], 90, 0);
    expect(east).toBeCloseTo(1, 9);
    expect(north).toBeCloseTo(0, 9);
    expect(bodyToLocal([0, 1, 0], 0, 20)[2]).toBeGreaterThan(0);
    expect(bodyToLocal([0, -1, 0], 0, 20)[2]).toBeLessThan(0);
  });

  it("pitches nose up in climb, nose down on fast glides, clamps at +-14 deg, and aligns mesh/local frame", () => {
    const climbing = pitchDeg(3.2, 28);
    const gliding = pitchDeg(-2.5, 50);
    expect(climbing).toBeGreaterThan(5);
    expect(climbing).toBeLessThanOrEqual(14);
    expect(gliding).toBeLessThan(-4);
    expect(gliding).toBeGreaterThanOrEqual(-14);
    expect(pitchDeg(0, 36)).toBe(0);
    expect(pitchDeg(25, 10)).toBe(14);
    expect(pitchDeg(-25, 10)).toBe(-14);

    // deck.gl positive pitch drops body +x downward, so nose-up climb maps to negative orientation[0].
    expect(gliderOrientation(90, 0, climbing)[0]).toBeCloseTo(-climbing, 6);
    expect(bodyToLocal([1, 0, 0], 90, 0, climbing)[2]).toBeGreaterThan(0);
    expect(bodyToLocal([1, 0, 0], 90, 0, gliding)[2]).toBeLessThan(0);
  });
});
