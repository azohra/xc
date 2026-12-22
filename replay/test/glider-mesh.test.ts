import { describe, expect, it } from "vitest";
import {
  bankDeg,
  bodyToLocal,
  canopyAccentMesh,
  canopyMesh,
  gliderOrientation,
  gliderSilhouette,
  lineMesh,
  pilotMesh,
  pitchDeg,
  suspensionLines,
  type GliderMesh,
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

describe("glider meshes", () => {
  it("builds indexed triangles with unit normals for canopy, accent, pilot, and lines", () => {
    wellFormed(canopyMesh());
    wellFormed(canopyAccentMesh());
    wellFormed(pilotMesh());
    wellFormed(lineMesh());
    expect(suspensionLines().length).toBeGreaterThan(40);
    expect(gliderSilhouette().length).toBeGreaterThan(100);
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
