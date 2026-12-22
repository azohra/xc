import { describe, expect, it } from "vitest";
import {
  createAirspaceIndex,
  createEmptyAirspaceIndex,
  DEFAULT_MAX_LEGAL_ALTITUDE_M,
  isInsideDomesticCanada,
  pointBlocked,
} from "../src/grid.js";
import type { AirspaceZoneCollection } from "../src/types.js";

function box(west: number, south: number, east: number, north: number): number[][][] {
  return [
    [
      [west, south],
      [east, south],
      [east, north],
      [west, north],
      [west, south],
    ],
  ];
}

const GRID_AIRSPACE: AirspaceZoneCollection = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: {
        id: "cyr-weekday",
        name: "CYR225 MOOSE JAW",
        zoneClass: "R",
        category: "cyr",
        floorM: 0,
        ceilingM: 5486,
        weekdayOnly: true,
        transponderRequired: false,
      },
      geometry: { type: "Polygon", coordinates: box(-106.0, 50.1, -105.0, 50.7) },
    },
    {
      type: "Feature",
      properties: {
        id: "shelf-class-c",
        name: "CALGARY SHELF CLASS C",
        zoneClass: "C",
        category: "class_c",
        floorM: 2100,
        ceilingM: 3810,
        weekdayOnly: false,
        transponderRequired: true,
      },
      geometry: { type: "Polygon", coordinates: box(-114.5, 50.8, -113.5, 51.4) },
    },
    {
      type: "Feature",
      properties: {
        id: "low-cz",
        name: "WHITEHORSE CZ",
        zoneClass: "D",
        category: "class_d",
        floorM: 0,
        ceilingM: 1500,
        weekdayOnly: false,
        transponderRequired: false,
      },
      geometry: { type: "Polygon", coordinates: box(-135.2, 60.6, -134.9, 60.8) },
    },
  ],
};

const PARKS: AirspaceZoneCollection = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: {
        id: "banff",
        name: "BANFF NATIONAL PARK",
        zoneClass: "P",
        category: "national_park",
        floorM: 0,
        ceilingM: 0,
        weekdayOnly: false,
        transponderRequired: false,
      },
      geometry: { type: "Polygon", coordinates: box(-116.4, 51.1, -115.4, 51.7) },
    },
  ],
};

describe("spatial AirspaceIndex grid", () => {
  it("reports empty index ceilings and domestic Canada border bounds cleanly", () => {
    const empty = createEmptyAirspaceIndex();
    expect(empty.zoneCount).toBe(0);
    expect(empty.pointCeilingM(51.5, -109.4)).toMatchObject({
      ceilingM: DEFAULT_MAX_LEGAL_ALTITUDE_M,
      blockedFromSurface: false,
      outsideCanada: false,
    });
    expect(empty.pointCeilingM(48.5, -109.4)).toMatchObject({
      ceilingM: 0,
      blockedFromSurface: true,
      outsideCanada: true,
    });
    expect(isInsideDomesticCanada(51.5, -109.4)).toBe(true);
    expect(isInsideDomesticCanada(48.9, -109.4)).toBe(false);
  });

  it("blocks weekday CYR zones on weekdays and opens them on weekends", () => {
    const index = createAirspaceIndex(GRID_AIRSPACE, PARKS);
    expect(index.zoneCount).toBe(4);

    expect(pointBlocked(index, 50.4, -105.5, 2000, { dayMode: "weekday" })).toBe(true);
    expect(index.pointBlocked(50.4, -105.5, 2000, { dayMode: "weekend" })).toBe(false);

    const weekdaySeg = index.segmentClearance(
      { lat: 50.4, lon: -106.5 },
      { lat: 50.4, lon: -104.5 },
      2000,
      { dayMode: "weekday" },
    );
    expect(weekdaySeg.clear).toBe(false);
    expect(weekdaySeg.blocker).toBe("CYR225 MOOSE JAW");

    const weekendSeg = index.segmentClearance(
      { lat: 50.4, lon: -106.5 },
      { lat: 50.4, lon: -104.5 },
      2000,
      { dayMode: "weekend" },
    );
    expect(weekendSeg.clear).toBe(true);

    expect(index.listWeekdayZonesInBounds([-107, 49.5, -104, 51.5])).toEqual(["CYR225 MOOSE JAW"]);
  });

  it("evaluates under-shelf headroom, low-CZ overflight, and optional park avoidance", () => {
    const index = createAirspaceIndex(GRID_AIRSPACE, PARKS);

    // Calgary shelf floor 2,100 m over 1,100 m valley -> 1,000 m headroom -> transit under shelf at 2,070 m.
    const underShelf = index.segmentEffectiveCeilingM(
      { lat: 51.1, lon: -114.8 },
      { lat: 51.1, lon: -113.2 },
      1100,
      3200,
    );
    expect(underShelf.clear).toBe(true);
    expect(underShelf.maxAllowedAltM).toBe(2070);

    // Low-topped Whitehorse CZ (ceiling 1,500 m over 700 m ground) can be legally overflown when BLH reaches 2,800 m.
    const overCz = index.segmentEffectiveCeilingM(
      { lat: 60.7, lon: -135.4 },
      { lat: 60.7, lon: -134.7 },
      700,
      2800,
      { allowOverflyLowZones: true },
    );
    expect(overCz.clear).toBe(true);

    // National parks are reported in pointCeilingM and optionally blocked.
    expect(index.pointCeilingM(51.4, -115.9, { avoidNationalParks: false })).toMatchObject({
      blockedFromSurface: false,
      inNationalPark: "BANFF NATIONAL PARK",
    });
    expect(index.pointCeilingM(51.4, -115.9, { avoidNationalParks: true })).toMatchObject({
      blockedFromSurface: true,
      limiterCategory: "national_park",
    });
  });
});
