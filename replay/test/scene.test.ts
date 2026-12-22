import type { StyleSpecification } from "maplibre-gl";
import { describe, expect, it } from "vitest";
import {
  MAPTILER_REPLAY_MAP_STYLES,
  OPEN_REPLAY_MAP_STYLES,
  createMaptilerStyleProvider,
  createOpenStyleProvider,
} from "../src/scene.js";

describe("createOpenStyleProvider", () => {
  it("resolves open AWS Terrarium DEM and keyless ESRI/OpenFreeMap styles without Carto", () => {
    const provider = createOpenStyleProvider();
    expect(provider.defaultStyleId).toBe("satellite");
    expect(provider.styles).toEqual(OPEN_REPLAY_MAP_STYLES);

    const satLight = provider.resolveStyle("satellite", "light") as StyleSpecification;
    expect(satLight.version).toBe(8);
    expect(Object.keys(satLight.sources)).toContain("esri-imagery");
    expect(Object.keys(satLight.sources)).toContain("esri-labels");
    expect(JSON.stringify(satLight)).not.toContain("cartocdn.com");

    const terrainStyle = provider.resolveStyle("terrain", "light") as StyleSpecification;
    expect(Object.keys(terrainStyle.sources)).toContain("esri-topo");

    expect(provider.resolveStyle("streets", "dark")).toBe(
      "https://tiles.openfreemap.org/styles/liberty",
    );
    expect(provider.resolveStyle("positron", "light")).toBe(
      "https://tiles.openfreemap.org/styles/positron",
    );

    const terrain = provider.resolveTerrain([-112.5, 52.0, -111.5, 53.0]);
    expect(terrain.id).toBe("open-terrarium");
    expect(terrain.source.encoding).toBe("terrarium");
  });

  it("uses regional DEM override when flight bounds fall within the regional box", () => {
    const provider = createOpenStyleProvider({
      regionalTerrain: {
        id: "regional-lidar",
        bounds: [-118, 49, -116, 50],
        source: {
          type: "raster-dem",
          encoding: "terrarium",
          tiles: ["https://example.test/lidar/{z}/{x}/{y}.png"],
          tileSize: 512,
        },
      },
    });

    expect(provider.resolveTerrain([-117.5, 49.2, -117.1, 49.6]).id).toBe("regional-lidar");
    expect(provider.resolveTerrain([-112.5, 52.0, -111.5, 53.0]).id).toBe("open-terrarium");
  });
});

describe("createMaptilerStyleProvider", () => {
  it("resolves themed MapTiler style URLs and falls back from regional DEM to MapTiler global terrain", () => {
    const provider = createMaptilerStyleProvider({
      apiKey: "test-key",
      regionalTerrain: {
        id: "regional-dem",
        bounds: [-118, 49, -116, 50],
        source: {
          type: "raster-dem",
          encoding: "terrarium",
          tiles: ["https://example.test/dem/{z}/{x}/{y}.png"],
        },
      },
    });

    expect(provider.defaultStyleId).toBe("hybrid");
    expect(provider.styles).toEqual(MAPTILER_REPLAY_MAP_STYLES);
    expect(provider.resolveStyle("outdoor-v2", "light")).toBe(
      "https://api.maptiler.com/maps/outdoor-v2/style.json?key=test-key",
    );
    expect(provider.resolveStyle("outdoor-v2", "dark")).toBe(
      "https://api.maptiler.com/maps/outdoor-v2-dark/style.json?key=test-key",
    );
    expect(provider.resolveTerrain([-117.5, 49.2, -117.1, 49.6]).id).toBe("regional-dem");
    expect(provider.resolveTerrain([-112.5, 52.0, -111.5, 53.0]).id).toBe("maptiler-global");
  });
});
