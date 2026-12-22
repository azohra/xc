import { describe, expect, it } from "vitest";
import {
  decodeElevation,
  demSourceForRegion,
  groundAt,
  groundProfile,
  hasGroundSamples,
  maptilerDemSource,
  sampleGround,
  terrariumDemSource,
  tilePixel,
  type TilePixels,
} from "../src/ground.js";
import type { FlightTrackFile } from "../src/types.js";

// A tile whose every pixel encodes the same height, Terrarium style.
function flatTile(elevationM: number): TilePixels {
  const value = elevationM + 32768;
  const data = new Uint8ClampedArray(512 * 512 * 4);
  for (let at = 0; at < data.length; at += 4) {
    data[at] = Math.floor(value / 256);
    data[at + 1] = Math.floor(value % 256);
    data[at + 2] = Math.round((value % 1) * 256);
    data[at + 3] = 255;
  }
  return { data, height: 512, width: 512 };
}

describe("decodeElevation", () => {
  it("reads both terrarium and mapbox encodings", () => {
    expect(decodeElevation("terrarium", 128, 0, 0)).toBe(0);
    expect(decodeElevation("terrarium", 135, 208, 0)).toBe(2000);
    expect(decodeElevation("mapbox", 1, 134, 160)).toBeCloseTo(0, 5);
  });
});

describe("demSourceForRegion", () => {
  it("prefers regional DEM when bounds fit inside and falls back outside", () => {
    const regional = {
      bounds: [-118.6, 48.8, -116.4, 50.4] as [number, number, number, number],
      source: terrariumDemSource((z, x, y) => `/terrain/${z}/${x}/${y}`),
    };
    const fallback = maptilerDemSource("test-key");

    expect(
      demSourceForRegion([-117.5, 49.1, -117.2, 49.4], regional, null)?.tileUrl(12, 1, 2),
    ).toBe("/terrain/12/1/2");
    expect(demSourceForRegion([-123, 49, -122.9, 49.1], regional, null)).toBeNull();
    expect(demSourceForRegion([-123, 49, -122.9, 49.1], regional, fallback)?.encoding).toBe(
      "mapbox",
    );
  });
});

describe("tilePixel", () => {
  it("places a point in its Web Mercator tile", () => {
    const at = tilePixel(0, 0, 1);
    expect([at.x, at.y]).toEqual([1, 1]);
    expect(at.pixelX).toBeCloseTo(0, 6);
    expect(tilePixel(-117.3, 49.3, 12).x).toBe(Math.floor(((180 - 117.3) / 360) * 4096));
  });
});

describe("sampleGround", () => {
  it("reads each point's height, fetching each tile once", async () => {
    const urls: string[] = [];
    const ground = await sampleGround(
      [
        [-117.3, 49.3],
        [-117.3001, 49.3001],
      ],
      { encoding: "terrarium", tileUrl: (z, x, y) => `${z}/${x}/${y}` },
      async (url) => {
        urls.push(url);
        return flatTile(1450);
      },
    );
    expect([...ground]).toEqual([1450, 1450]);
    expect(urls).toHaveLength(1);
  });

  it("leaves a point it could not read as unknown", async () => {
    const ground = await sampleGround(
      [[-117.3, 49.3]],
      { encoding: "terrarium", tileUrl: () => "missing" },
      async () => null,
    );
    expect(Number.isNaN(ground[0])).toBe(true);
  });
});

describe("groundProfile", () => {
  const file: FlightTrackFile = {
    altitudes: Array.from({ length: 21 }, () => 2000),
    altitudesBaro: null,
    id: "f",
    latitudes: Array.from({ length: 21 }, () => 49.3),
    longitudes: Array.from({ length: 21 }, (_, index) => -117.3 + index * 0.0001),
    seconds: Array.from({ length: 21 }, (_, index) => index),
    startMs: 1_000_000,
    version: 1,
  };

  it("samples every few seconds and answers in between", async () => {
    const profile = await groundProfile(
      file,
      { encoding: "terrarium", tileUrl: () => "t" },
      async () => flatTile(900),
    );
    expect(profile.timesMs.length).toBe(5);
    expect(hasGroundSamples(profile)).toBe(true);
    expect(groundAt(profile, 1_000_000 + 7_500)).toBe(900);
    expect(groundAt(profile, 999_000)).toBeNull();
  });

  it("reports empty ground profiles when no tiles answer and exposes MapTiler fallback", async () => {
    const empty = await groundProfile(
      file,
      { encoding: "terrarium", tileUrl: () => "missing" },
      async () => null,
    );
    expect(hasGroundSamples(empty)).toBe(false);
    expect(maptilerDemSource("test-key").tileUrl(12, 1, 2)).toContain("terrain-rgb-v2/12/1/2.webp");
  });
});
