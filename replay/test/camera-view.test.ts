import { MapView } from "@deck.gl/core";
import { describe, expect, it } from "vitest";
import { cameraView } from "../src/camera-view.js";

// Where MapLibre puts a point given in camera space (x right, y down the
// screen, z ahead): it turns the scene by -roll about the view axis in that
// y-down space, then flips y into clip space.
function mapLibreScreen([x, y]: [number, number], rollDeg: number): [number, number] {
  const roll = (-rollDeg * Math.PI) / 180;
  return [x * Math.cos(roll) - y * Math.sin(roll), x * Math.sin(roll) + y * Math.cos(roll)];
}

describe("cameraView", () => {
  const CameraView = cameraView(MapView);
  const project = (rollDeg: number, point: [number, number, number]) => {
    const viewport = new CameraView({ fovy: 60, rollDeg: () => rollDeg }).makeViewport({
      width: 800,
      height: 600,
      viewState: { longitude: -117, latitude: 49, zoom: 14, pitch: 50, bearing: 30 },
    })!;
    const [x, y] = viewport.project(point);
    return [x - 400, y - 300] as [number, number];
  };

  it("rolls deck.gl's layers the way MapLibre rolls the terrain", () => {
    for (const point of [
      [-117.004, 49.001, 0],
      [-116.997, 49.003, 400],
    ] as [number, number, number][]) {
      const level = project(0, point);
      for (const roll of [15, -15, 40]) {
        const [x, y] = project(roll, point);
        const [expectedX, expectedY] = mapLibreScreen(level, roll);
        expect(x).toBeCloseTo(expectedX, 3);
        expect(y).toBeCloseTo(expectedY, 3);
      }
    }
  });
});
