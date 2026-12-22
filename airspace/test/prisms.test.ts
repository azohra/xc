import { describe, expect, it } from "vitest";
import {
  airspaceCategoryStyle,
  buildAirspace3dPrisms,
  buildClassBCeilingSheet,
  CLASS_B_CEILING_M,
  filterAirspaceCollection,
  formatAirspaceBand,
  mergeAirspaceCollections,
  normalizeAirspaceCollection,
} from "../src/prisms.js";
import type { AirspaceZoneCollection } from "../src/types.js";

function square(west: number, south: number, east: number, north: number): number[][][] {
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

const SAMPLE_DAH_COLLECTION: AirspaceZoneCollection = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: {
        id: "cyr225-moose-jaw",
        name: "CYR225 MOOSE JAW, SK",
        zoneClass: "R",
        category: "cyr",
        floorM: 0,
        ceilingM: 5486,
        weekdayOnly: true,
        transponderRequired: false,
      },
      geometry: { type: "Polygon", coordinates: square(-106.0, 50.0, -105.0, 50.8) },
    },
    {
      type: "Feature",
      properties: {
        id: "cyr204-cold-lake",
        name: "CYR204 COLD LAKE, AB",
        zoneClass: "R",
        category: "cyr",
        floorM: 0,
        ceilingM: 18288,
        weekdayOnly: true,
        transponderRequired: false,
      },
      geometry: { type: "Polygon", coordinates: square(-111.0, 54.4, -109.5, 55.4) },
    },
    {
      type: "Feature",
      properties: {
        id: "calgary-class-c",
        name: "CALGARY TERMINAL CLASS C",
        zoneClass: "C",
        category: "class_c",
        floorM: 1524,
        ceilingM: 3810,
        weekdayOnly: false,
        transponderRequired: true,
      },
      geometry: { type: "Polygon", coordinates: square(-114.5, 50.8, -113.5, 51.4) },
    },
    {
      type: "Feature",
      properties: {
        id: "calgary-trsp-e",
        name: "CALGARY TRSP REQ CLASS E",
        zoneClass: "E",
        category: "transponder_e",
        floorM: 1981,
        ceilingM: 3810,
        weekdayOnly: false,
        transponderRequired: true,
      },
      geometry: { type: "Polygon", coordinates: square(-114.8, 50.6, -113.2, 51.6) },
    },
    {
      type: "Feature",
      properties: {
        id: "high-shelf-a",
        name: "HIGH LEVEL CLASS A",
        zoneClass: "A",
        category: "class_a_b",
        floorM: 5486,
        ceilingM: 18288,
        weekdayOnly: false,
        transponderRequired: true,
      },
      geometry: { type: "Polygon", coordinates: square(-115.0, 50.0, -110.0, 55.0) },
    },
    {
      type: "Feature",
      properties: {
        id: "cya202-chipman",
        name: "CYA202 (S) CHIPMAN, AB",
        zoneClass: "F",
        category: "cya_soaring",
        floorM: 0,
        ceilingM: 3810,
        weekdayOnly: false,
        transponderRequired: false,
      },
      geometry: { type: "Polygon", coordinates: square(-112.9, 53.5, -112.4, 53.8) },
    },
    {
      type: "Feature",
      properties: {
        id: "banff-np",
        name: "BANFF NATIONAL PARK OF CANADA",
        zoneClass: "NP",
        category: "national_park",
        floorM: 0,
        ceilingM: 0,
        weekdayOnly: false,
        transponderRequired: false,
      },
      geometry: { type: "Polygon", coordinates: square(-116.6, 51.0, -115.2, 51.8) },
    },
  ],
};

describe("3D airspace normalization, filtering, and prism geometry", () => {
  it("opens weekday-only military blocks on weekend mode and respects maxFloorM", () => {
    const weekday = filterAirspaceCollection(SAMPLE_DAH_COLLECTION, {
      dayMode: "weekday",
      maxFloorM: 3810,
    });
    const weekend = filterAirspaceCollection(SAMPLE_DAH_COLLECTION, {
      dayMode: "weekend",
      maxFloorM: 3810,
    });

    expect(weekday.features.map((f) => f.properties.id)).toContain("cyr225-moose-jaw");
    expect(weekday.features.map((f) => f.properties.id)).toContain("cyr204-cold-lake");
    expect(weekday.features.map((f) => f.properties.id)).not.toContain("high-shelf-a");
    // National parks remain included regardless of maxFloorM when includeNationalParks is true.
    expect(weekday.features.map((f) => f.properties.id)).toContain("banff-np");

    expect(weekend.features.map((f) => f.properties.id)).not.toContain("cyr225-moose-jaw");
    expect(weekend.features.map((f) => f.properties.id)).not.toContain("cyr204-cold-lake");
    expect(weekend.features.map((f) => f.properties.id)).toContain("calgary-class-c");
    expect(weekend.features.map((f) => f.properties.id)).toContain("calgary-trsp-e");
  });

  it("assigns refined low-alpha aviation palette and builds scaled 3D prisms + Class B ceiling sheet", () => {
    const prisms = buildAirspace3dPrisms(SAMPLE_DAH_COLLECTION, {
      dayMode: "weekday",
      maxFloorM: 3810,
      relief: 1.5,
    });
    const cyr = prisms.find((p) => p.name.includes("CYR225"))!;
    const trspE = prisms.find((p) => p.category === "transponder_e")!;
    const soaring = prisms.find((p) => p.category === "cya_soaring")!;
    const park = prisms.find((p) => p.category === "national_park")!;

    expect(cyr.fillColor[0]).toBeGreaterThan(200);
    expect(cyr.fillColor[3]).toBeLessThanOrEqual(40);
    expect(trspE.fillColor[0]).toBeGreaterThan(200);
    expect(trspE.fillColor[1]).toBeGreaterThan(120);
    expect(soaring.fillColor[2]).toBeGreaterThan(200);
    expect(park.lineColor[1]).toBeGreaterThan(180);

    expect(airspaceCategoryStyle("class_c")).toEqual({
      fillColor: cyr.fillColor,
      lineColor: cyr.lineColor,
    });
    expect(trspE.polygon[0][0][2]).toBeCloseTo(1981 * 1.5, 1);
    expect(formatAirspaceBand(SAMPLE_DAH_COLLECTION.features[0].properties)).toContain(
      "CYR Restricted",
    );

    const sheet = buildClassBCeilingSheet([-115, 50, -105, 55], { relief: 1 });
    expect(sheet.altitudeM).toBe(CLASS_B_CEILING_M);
    expect(sheet.polygon[0][2]).toBe(3810);
    expect(sheet.perimeter).toHaveLength(5);
    expect(sheet.label).toBe("12,500 ft · Class B");
    expect(sheet.lattice).toHaveLength(8);
    for (const [from, to] of sheet.lattice) expect([from[2], to[2]]).toEqual([3810, 3810]);
  });

  it("keeps the zone's own id on every part of a multi-polygon", () => {
    const parts = (id: string | number) =>
      buildAirspace3dPrisms({
        features: [
          {
            properties: { id, name: "CYA", category: "cya_hazard", floorM: 0, ceilingM: 1000 },
            geometry: {
              type: "MultiPolygon",
              coordinates: [square(-106, 50, -105, 51), square(-104, 50, -103, 51)],
            },
          },
        ],
      }).map(({ id: partId, zoneId }) => [zoneId, partId]);
    expect(parts("cya-7")).toEqual([
      ["cya-7", "cya-7-0"],
      ["cya-7", "cya-7-1"],
    ]);
    expect(parts(42)[1]).toEqual(["42", "42-1"]);
  });

  it("distinguishes non-transponder Class E from transponder-mandatory Class E", () => {
    const prisms = buildAirspace3dPrisms(
      {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            properties: {
              name: "CASTLEGAR CZ",
              zoneClass: "E",
              floorM: 495,
              ceilingM: 1410,
              transponderRequired: false,
            },
            geometry: { type: "Polygon", coordinates: square(-117.7, 49.2, -117.5, 49.4) },
          },
        ],
      },
      { dayMode: "weekday" },
    );
    expect(prisms).toHaveLength(1);
    expect(prisms[0].category).toBe("class_e");
    expect(prisms[0].band).toMatch(/^Class E ·/);
    expect(prisms[0].band).not.toContain("TRSP REQ");
  });

  it("normalizes snake_case DAH and NRCan park GeoJSON and merges collections", () => {
    const dahRaw = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: {
            name: "CYR303 MOOSE JAW, SK",
            airspace_class: "R",
            category: "cyr",
            schedule: "weekday",
            transponder_required: false,
            floor_m: 0,
            ceiling_m: 4572,
          },
          geometry: { type: "Polygon" as const, coordinates: square(-106, 50, -105.5, 50.5) },
        },
      ],
    };
    const parksRaw = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: {
            adminAreaId: "BANF",
            adminAreaNameEng: "BANFF NATIONAL PARK OF CANADA",
            distributionType: "NP",
            jurisdiction: "AB",
          },
          geometry: { type: "Polygon" as const, coordinates: square(-116.5, 51.0, -115.3, 51.8) },
        },
      ],
    };

    const normalized = normalizeAirspaceCollection(dahRaw);
    expect(normalized.features).toHaveLength(1);
    expect(normalized.features[0].properties.weekdayOnly).toBe(true);
    expect(normalized.features[0].properties.zoneClass).toBe("R");
    expect(normalized.features[0].properties.ceilingM).toBe(4572);

    const merged = mergeAirspaceCollections(dahRaw, parksRaw);
    expect(merged.features).toHaveLength(2);
    expect(merged.features[1].properties).toMatchObject({
      name: "BANFF NATIONAL PARK OF CANADA",
      category: "national_park",
      parkId: "BANF",
      province: "AB",
      transponderRequired: false,
    });
  });
});
