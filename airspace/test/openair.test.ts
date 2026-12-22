import { haversineDistanceKm, KM_PER_NAUTICAL_MILE, pointInPolygon } from "@azohra/xc.core";
import { describe, expect, it } from "vitest";
import {
  formatOpenAirCoord,
  generateFilteredOpenAir,
  parseOpenAir,
  parseOpenAirAltitudeM,
  parseOpenAirCoord,
} from "../src/openair.js";
import type { AirspaceZoneCollection } from "../src/types.js";

const SAMPLE_AIRSPACE: AirspaceZoneCollection = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: {
        id: "cyr225",
        name: "CYR225 MOOSE JAW, SK",
        zoneClass: "R",
        category: "cyr",
        floorM: 0,
        ceilingM: 5486,
        weekdayOnly: true,
        transponderRequired: false,
      },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [-106.0, 50.2],
            [-105.0, 50.2],
            [-105.0, 50.8],
            [-106.0, 50.8],
            [-106.0, 50.2],
          ],
        ],
      },
    },
    {
      type: "Feature",
      properties: {
        id: "regina-trsp-e",
        name: "REGINA TERMINAL",
        zoneClass: "E",
        category: "transponder_e",
        floorM: 1219,
        ceilingM: 3810,
        weekdayOnly: false,
        transponderRequired: true,
      },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [-105.0, 50.2],
            [-104.2, 50.2],
            [-104.2, 50.7],
            [-105.0, 50.7],
            [-105.0, 50.2],
          ],
        ],
      },
    },
    {
      type: "Feature",
      properties: {
        id: "vancouver-c",
        name: "VANCOUVER CLASS C",
        zoneClass: "C",
        category: "class_c",
        floorM: 0,
        ceilingM: 3810,
        weekdayOnly: false,
        transponderRequired: true,
      },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [-123.5, 49.0],
            [-122.5, 49.0],
            [-122.5, 49.4],
            [-123.5, 49.4],
            [-123.5, 49.0],
          ],
        ],
      },
    },
    {
      type: "Feature",
      properties: {
        id: "grasslands-np",
        name: "GRASSLANDS NATIONAL PARK",
        zoneClass: "NP",
        category: "national_park",
        floorM: 0,
        ceilingM: 0,
        weekdayOnly: false,
        transponderRequired: false,
      },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [-107.8, 49.05],
            [-107.2, 49.05],
            [-107.2, 49.3],
            [-107.8, 49.3],
            [-107.8, 49.05],
          ],
        ],
      },
    },
  ],
};

describe("OpenAir parser and exporter", () => {
  it("parses coordinates across DMS, decimal-minute, and decimal-degree notations", () => {
    expect(parseOpenAirCoord("51:30:00.0N 109:15:00.0W")).toEqual([-109.25, 51.5]);
    expect(parseOpenAirCoord("51:30:00 N 109:15:00 W")).toEqual([-109.25, 51.5]);
    expect(parseOpenAirCoord("51:30.000 N 109:15.000 W")).toEqual([-109.25, 51.5]);
    expect(parseOpenAirCoord("45.5S 170.25E")).toEqual([170.25, -45.5]);
    expect(formatOpenAirCoord(51.5, -109.25)).toBe("51:30:00.0N 109:15:00.0W");
    // Exact 60.0" carry check
    expect(formatOpenAirCoord(50.999999, -109.999999)).toBe("51:00:00.0N 110:00:00.0W");
  });

  it("parses SFC, GND, UNL, FL, FT, and M altitude limits", () => {
    expect(parseOpenAirAltitudeM("SFC")).toBe(0);
    expect(parseOpenAirAltitudeM("GND")).toBe(0);
    expect(parseOpenAirAltitudeM("FL125")).toBe(3810);
    expect(parseOpenAirAltitudeM("4000FT MSL")).toBe(1219);
    expect(parseOpenAirAltitudeM("1500M MSL")).toBe(1500);
    expect(parseOpenAirAltitudeM("UNL")).toBe(18288);
  });

  it("parses DP polygons, DC circles, DA arcs, and DB point-to-point arcs with V X= and V D=", () => {
    const air = `
* OpenAir geometry test
AC C
AN CALGARY CIRCLE
AL SFC
AH 12500FT MSL
V X=51:06:00N 114:01:00W
DC 10

AC D
AN SECTOR ARC DA
AL 2000FT MSL
AH FL125
V X=50:00:00N 110:00:00W
V D=+
DP 50:00:00N 110:00:00W
DA 5, 0, 90

AC E
AN SECTOR ARC DB [TRSP REQ]
AL 3000FT MSL
AH 12500FT MSL
V X=50:00:00N 110:00:00W
V D=-
DP 50:00:00N 110:00:00W
DB 50:05:00N 110:00:00W, 50:00:00N 110:07:47W
`;

    const parsed = parseOpenAir(air, { circleSegments: 36, arcStepDeg: 10 });
    expect(parsed.features).toHaveLength(3);

    const [circle, daSector, dbSector] = parsed.features;
    expect(circle.properties.category).toBe("class_c");
    expect(circle.properties.ceilingM).toBe(3810);
    expect(circle.geometry.type).toBe("Polygon");
    if (circle.geometry.type === "Polygon") {
      const ring = circle.geometry.coordinates[0];
      expect(ring.length).toBeGreaterThanOrEqual(36);
      expect(ring[0]).toEqual(ring[ring.length - 1]);
      // Center is inside, 10 NM radius matches expected distance.
      expect(pointInPolygon(-114.0167, 51.1, circle.geometry.coordinates)).toBe(true);
      const radiusKm = haversineDistanceKm(
        { latitude: 51.1, longitude: -114.016667 },
        { latitude: ring[0][1], longitude: ring[0][0] },
      );
      expect(radiusKm).toBeCloseTo(10 * KM_PER_NAUTICAL_MILE, 0);
    }

    expect(daSector.properties.category).toBe("class_d");
    expect(daSector.properties.ceilingM).toBe(3810);
    if (daSector.geometry.type === "Polygon") {
      // Northeast quadrant of (50N, 110W) should be inside the clockwise 0 -> 90 deg sector.
      expect(pointInPolygon(-109.96, 50.03, daSector.geometry.coordinates)).toBe(true);
      expect(pointInPolygon(-110.04, 50.03, daSector.geometry.coordinates)).toBe(false);
    }

    expect(dbSector.properties.category).toBe("transponder_e");
    expect(dbSector.properties.transponderRequired).toBe(true);
    if (dbSector.geometry.type === "Polygon") {
      // Counter-clockwise arc from north (0 deg) to west (270 deg) encloses the NW quadrant.
      expect(pointInPolygon(-110.04, 50.03, dbSector.geometry.coordinates)).toBe(true);
      expect(pointInPolygon(-109.96, 50.03, dbSector.geometry.coordinates)).toBe(false);
    }
  });

  it("round-trips filtered OpenAir export back through parseOpenAir preserving schedule, bounds, and classes", () => {
    const skBounds: [number, number, number, number] = [-110.0, 49.0, -102.0, 52.5];
    const weekdayAir = generateFilteredOpenAir(SAMPLE_AIRSPACE, {
      dayMode: "weekday",
      bounds: skBounds,
      includeNationalParks: false,
    });
    expect(weekdayAir).toContain("AN CYR225 MOOSE JAW, SK");
    expect(weekdayAir).toContain("AN REGINA TERMINAL [TRSP REQ]");
    expect(weekdayAir).not.toContain("VANCOUVER CLASS C");
    expect(weekdayAir).not.toContain("GRASSLANDS NATIONAL PARK");

    const reparsed = parseOpenAir(weekdayAir);
    expect(reparsed.features).toHaveLength(2);
    const cyr = reparsed.features.find((f) => f.properties.name.includes("CYR225"))!;
    const trspE = reparsed.features.find((f) => f.properties.name.includes("REGINA TERMINAL"))!;
    expect(cyr.properties.category).toBe("cyr");
    expect(cyr.properties.weekdayOnly).toBe(true);
    expect(cyr.properties.floorM).toBe(0);
    expect(cyr.properties.ceilingM).toBeCloseTo(5486, -1);

    expect(trspE.properties.category).toBe("transponder_e");
    expect(trspE.properties.transponderRequired).toBe(true);
    expect(trspE.properties.floorM).toBeCloseTo(1219, -1);
    expect(trspE.properties.ceilingM).toBe(3810);

    const weekendAir = generateFilteredOpenAir(SAMPLE_AIRSPACE, {
      dayMode: "weekend",
      bounds: skBounds,
      includeNationalParks: true,
    });
    expect(weekendAir).not.toContain("CYR225 MOOSE JAW");
    expect(weekendAir).toContain("AN GRASSLANDS NATIONAL PARK");
    expect(weekendAir).toContain("AC P");
  });
});

describe("OpenAir parsing edge cases", () => {
  it("reads altitude limits in metres and feet", () => {
    const cases: [string, number][] = [
      ["1500M AGL", 1600],
      ["1500 m amsl", 1500],
      ["1500MSL", 457],
      ["12.5M", 13],
      ["1.2.3M", 2],
      ["1500 MSL", 457],
      ["FL 95.5", 2911],
      ["1000 FEET", 305],
      ["1000'", 305],
      ["1000 FT 300M", 305],
      ["12.M", 4],
      ["4500 MSL 300M", 1372],
      ["500MX 300M", 300],
      ["MSL", 0],
      ["2500MSL", 762],
      ["2500 MSL", 762],
      ["6500MSL", 1981],
      ["18000MSL", 5486],
      ["2500AMSL", 762],
      ["1500M", 1500],
      ["1500M MSL", 1500],
      ["1500MMSL", 1500],
      ["1500 M AGL", 1600],
      ["1500MAGL", 1600],
      ["700AGL", 313],
      ["2200AGL", 771],
      ["700FTAGL", 313],
    ];
    for (const [raw, expected] of cases) {
      expect([raw, parseOpenAirAltitudeM(raw, 100)]).toEqual([raw, expected]);
    }
  });

  const square = "DP 50:00N 110:00W\nDP 50:10N 110:00W\nDP 50:10N 109:50W\n";

  it("splits directives and V assignments on any whitespace", () => {
    const parsed = parseOpenAir(
      `ac\t\tC\nAN   Spaced  Name  \nV\tx =  50:00N 110:00W\nv d\t= -\nABC ignored\nAN\nDC 1`,
    );
    expect(parsed.features.map((f) => [f.properties.zoneClass, f.properties.name])).toEqual([
      ["C", "Spaced  Name"],
    ]);
  });

  it("ignores directives whose argument holds a stray line terminator", () => {
    const parsed = parseOpenAir(`AC C\nAN Kept\nAN Dropped\rName\nAN Dropped\u2028Name\n${square}`);
    expect(parsed.features[0].properties.name).toBe("Kept");
  });

  const spaces = " ".repeat(50_000);

  it("stays linear on a long digit run", () => {
    const started = performance.now();
    expect(parseOpenAirAltitudeM("9".repeat(50_000))).toBe(Infinity);
    expect(performance.now() - started).toBeLessThan(250);
  });

  it.each([
    ["a padded directive", `A ${spaces}`],
    ["a padded assignment", `V A=${spaces}`],
    ["a directive broken by a line terminator", `AN${spaces}x\u2028y`],
  ])("stays linear on %s", (_, text) => {
    const started = performance.now();
    expect(parseOpenAir(text).features).toEqual([]);
    expect(performance.now() - started).toBeLessThan(250);
  });
});
