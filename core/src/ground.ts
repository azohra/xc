import { degreesToRadians } from "@azohra/meteo.core";
import type { FlightBounds, FlightTrackFile } from "./types.js";

const PROFILE_ZOOM = 12;
const TILE_SIZE = 512;
const PROFILE_STEP_S = 5;

export type DemEncoding = "terrarium" | "mapbox";

export type DemSource = {
  encoding: DemEncoding;
  tileUrl(z: number, x: number, y: number): string;
};

export function maptilerDemSource(maptilerKey: string): DemSource {
  return {
    encoding: "mapbox",
    tileUrl: (z, x, y) =>
      `https://api.maptiler.com/tiles/terrain-rgb-v2/${z}/${x}/${y}.webp?key=${maptilerKey}`,
  };
}

export function terrariumDemSource(
  tileUrl: (z: number, x: number, y: number) => string,
): DemSource {
  return { encoding: "terrarium", tileUrl };
}

export function mapboxDemSource(tileUrl: (z: number, x: number, y: number) => string): DemSource {
  return { encoding: "mapbox", tileUrl };
}

/** True when `inner` fits completely inside `outer`. */
export function boundsWithin(inner: FlightBounds, outer: FlightBounds): boolean {
  return (
    inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3]
  );
}

/** Picks a high-resolution regional DEM when `bounds` fall inside it, falling back to `fallback`. */
export function demSourceForRegion(
  bounds: FlightBounds,
  regional: { bounds: FlightBounds; source: DemSource } | null,
  fallback: DemSource | null,
): DemSource | null {
  if (regional && boundsWithin(bounds, regional.bounds)) return regional.source;
  return fallback;
}

export function decodeElevation(encoding: DemEncoding, r: number, g: number, b: number): number {
  return encoding === "terrarium"
    ? r * 256 + g + b / 256 - 32768
    : -10_000 + (r * 65_536 + g * 256 + b) * 0.1;
}

/** Web Mercator tile and fractional pixel within it for a point. */
export function tilePixel(longitude: number, latitude: number, zoom: number) {
  const scale = 2 ** zoom;
  const sine = Math.sin(degreesToRadians(latitude));
  const worldX = ((longitude + 180) / 360) * scale;
  const worldY = (0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI)) * scale;
  const x = Math.floor(worldX);
  const y = Math.floor(worldY);
  return { pixelX: (worldX - x) * TILE_SIZE, pixelY: (worldY - y) * TILE_SIZE, x, y };
}

export type TilePixels = { data: Uint8ClampedArray; width: number; height: number };
export type TileLoader = (url: string) => Promise<TilePixels | null>;

type DecodedBitmap = { width: number; height: number; close?: () => void };
type CanvasContext2d = {
  drawImage(bitmap: DecodedBitmap, dx: number, dy: number): void;
  getImageData(sx: number, sy: number, sw: number, sh: number): { data: Uint8ClampedArray };
};
type RasterDecodeHost = {
  createImageBitmap?: (source: unknown) => Promise<DecodedBitmap>;
  OffscreenCanvas?: new (
    width: number,
    height: number,
  ) => {
    getContext(id: "2d", options?: { willReadFrequently?: boolean }): CanvasContext2d | null;
  };
};

async function loadTileFromNetwork(url: string): Promise<TilePixels | null> {
  const host = globalThis as unknown as RasterDecodeHost;
  if (!host.createImageBitmap || !host.OffscreenCanvas) return null;
  const response = await fetch(url);
  if (!response.ok) return null;
  const bitmap = await host.createImageBitmap(await response.blob());
  try {
    const canvas = new host.OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    return { data, height: bitmap.height, width: bitmap.width };
  } finally {
    bitmap.close?.();
  }
}

/** Ground elevation, metres, at each point; NaN where no tile answered. */
export async function sampleGround(
  points: [number, number][],
  source: DemSource,
  loadTile: TileLoader = loadTileFromNetwork,
  zoom = PROFILE_ZOOM,
): Promise<Float32Array> {
  const ground = new Float32Array(points.length).fill(Number.NaN);
  const byTile = new Map<string, { x: number; y: number; members: number[] }>();
  const located = points.map(([longitude, latitude], index) => {
    const at = tilePixel(longitude, latitude, zoom);
    const key = `${at.x}/${at.y}`;
    const group = byTile.get(key) ?? { members: [], x: at.x, y: at.y };
    group.members.push(index);
    byTile.set(key, group);
    return at;
  });
  await Promise.all(
    [...byTile.values()].map(async ({ x, y, members }) => {
      const tile = await loadTile(source.tileUrl(zoom, x, y)).catch(() => null);
      if (!tile) return;
      const elevation = (column: number, row: number) => {
        const cx = Math.min(tile.width - 1, Math.max(0, column));
        const cy = Math.min(tile.height - 1, Math.max(0, row));
        const at = (cy * tile.width + cx) * 4;
        return decodeElevation(
          source.encoding,
          tile.data[at],
          tile.data[at + 1],
          tile.data[at + 2],
        );
      };
      for (const index of members) {
        // Pixel centres sit at +0.5; interpolate bilinearly between the four around.
        const px = (located[index].pixelX * tile.width) / TILE_SIZE - 0.5;
        const py = (located[index].pixelY * tile.height) / TILE_SIZE - 0.5;
        const column = Math.floor(px);
        const row = Math.floor(py);
        const fx = px - column;
        const fy = py - row;
        ground[index] =
          elevation(column, row) * (1 - fx) * (1 - fy) +
          elevation(column + 1, row) * fx * (1 - fy) +
          elevation(column, row + 1) * (1 - fx) * fy +
          elevation(column + 1, row + 1) * fx * fy;
      }
    }),
  );
  return ground;
}

export type GroundProfile = {
  timesMs: Float64Array;
  groundM: Float32Array;
};

/** The ground under a track, sampled every few seconds of flight. */
export async function groundProfile(
  file: FlightTrackFile,
  source: DemSource,
  loadTile?: TileLoader,
): Promise<GroundProfile> {
  const indices: number[] = [];
  let next = -Infinity;
  for (let index = 0; index < file.seconds.length; index += 1) {
    if (file.seconds[index] >= next || index === file.seconds.length - 1) {
      indices.push(index);
      next = file.seconds[index] + PROFILE_STEP_S;
    }
  }
  const groundM = await sampleGround(
    indices.map((index) => [file.longitudes[index], file.latitudes[index]]),
    source,
    loadTile,
  );
  return {
    groundM,
    timesMs: Float64Array.from(indices, (index) => file.startMs + file.seconds[index] * 1000),
  };
}

/** True when at least one ground elevation sample decoded cleanly. */
export function hasGroundSamples(profile: GroundProfile): boolean {
  for (let index = 0; index < profile.groundM.length; index += 1) {
    if (Number.isFinite(profile.groundM[index])) return true;
  }
  return false;
}

/** Ground elevation under the track at a moment; null off the profile. */
export function groundAt(profile: GroundProfile, tMs: number): number | null {
  const { timesMs, groundM } = profile;
  if (timesMs.length === 0 || tMs < timesMs[0] || tMs > timesMs[timesMs.length - 1]) return null;
  let low = 0;
  let high = timesMs.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (timesMs[middle] <= tMs) low = middle;
    else high = middle;
  }
  const span = timesMs[high] - timesMs[low];
  const ratio = span > 0 ? (tMs - timesMs[low]) / span : 0;
  const value = groundM[low] + (groundM[high] - groundM[low]) * ratio;
  return Number.isFinite(value) ? value : null;
}
