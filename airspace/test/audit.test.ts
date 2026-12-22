import type { FlightTrackFile, XcRouteOverlay } from "@azohra/xc.core";
import { describe, expect, it } from "vitest";
import { auditTrackCompliance, checkUsBorder } from "../src/audit.js";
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

const TEST_AIRSPACE: AirspaceZoneCollection = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: {
        id: "cyr225",
        name: "CYR225 MOOSE JAW, SK",
        zoneClass: "R",
        category: "cyr",
        floorM: 900,
        ceilingM: 5486,
        weekdayOnly: true,
        transponderRequired: false,
      },
      geometry: { type: "Polygon", coordinates: box(-106.2, 50.1, -105.2, 50.7) },
    },
    {
      type: "Feature",
      properties: {
        id: "grasslands-np",
        name: "GRASSLANDS NATIONAL PARK OF CANADA",
        zoneClass: "NP",
        category: "national_park",
        floorM: 0,
        ceilingM: 0,
        weekdayOnly: false,
        transponderRequired: false,
      },
      geometry: { type: "Polygon", coordinates: box(-107.8, 49.05, -107.2, 49.3) },
    },
  ],
};

function makeTrack(
  points: Array<{ sec: number; lon: number; lat: number; gpsM: number; baroM?: number }>,
  startMs = Date.UTC(2027, 5, 21, 18, 0, 0),
): FlightTrackFile {
  const hasBaro = points.every((p) => p.baroM !== undefined);
  return {
    version: 2,
    id: "audit-track",
    startMs,
    seconds: points.map((p) => p.sec),
    longitudes: points.map((p) => p.lon),
    latitudes: points.map((p) => p.lat),
    altitudes: points.map((p) => p.gpsM),
    altitudesBaro: hasBaro ? points.map((p) => p.baroM!) : null,
  };
}

describe("HPAC / FAI compliance auditor", () => {
  it("passes a clean Canadian prairie tow flight with valid release height, airspace clearance, and twilight margin", () => {
    const pts = [];
    for (let s = 0; s <= 200; s += 10) {
      pts.push({
        sec: s,
        lon: -109.42 + s * 0.0001,
        lat: 51.47,
        gpsM: 685 + s * 3.5,
        baroM: 680 + s * 3.5,
      });
    }
    for (let s = 210; s <= 1200; s += 10) {
      const gps = s < 250 ? 1385 - (s - 200) * 0.8 : 2600;
      pts.push({ sec: s, lon: -109.4 + s * 0.0003, lat: 51.47, gpsM: gps, baroM: gps - 10 });
    }

    const report = auditTrackCompliance(makeTrack(pts), TEST_AIRSPACE, {
      dayMode: "weekday",
      launchGroundElevationM: 685,
      isTow: true,
      hasGRecord: true,
      gRecordLineCount: 3,
    });

    expect(report.overallStatus).toBe("pass");
    expect(report.towRelease.detected).toBe(true);
    expect(report.towRelease.releaseAglM).toBeCloseTo(700, 0);
    expect(report.towRelease.compliant).toBe(true);
    expect(report.airspace.compliant).toBe(true);
    expect(report.airspace.classBCompliant).toBe(true);
    expect(report.civilTwilight.compliant).toBe(true);
    expect(report.civilTwilight.marginMin).toBeGreaterThan(400);
  });

  it("catches a weekday CYR incursion and clears it on weekend mode, plus catches baro-only penetration", () => {
    const pts = [];
    for (let s = 0; s <= 300; s += 10) {
      pts.push({
        sec: s,
        lon: -106.0 + s * 0.002,
        lat: 50.4,
        gpsM: 880,
        baroM: 1050,
      });
    }
    const track = makeTrack(pts);

    const weekdayReport = auditTrackCompliance(track, TEST_AIRSPACE, {
      dayMode: "weekday",
      isTow: false,
    });
    expect(weekdayReport.overallStatus).toBe("fail");
    expect(weekdayReport.airspace.hardIncursions).toHaveLength(1);
    expect(weekdayReport.airspace.hardIncursions[0]).toMatchObject({
      name: "CYR225 MOOSE JAW, SK",
      category: "cyr",
      altitudeSource: "baro",
      maxExcursionM: 150,
    });

    const weekendReport = auditTrackCompliance(track, TEST_AIRSPACE, {
      dayMode: "weekend",
      isTow: false,
    });
    expect(weekendReport.airspace.hardIncursions).toHaveLength(0);
    expect(weekendReport.airspace.compliant).toBe(true);
  });

  it("catches >12,500 ft (3,810 m) Class B ceiling excursion", () => {
    const pts = [
      { sec: 0, lon: -109.4, lat: 51.5, gpsM: 1200, baroM: 1200 },
      { sec: 60, lon: -109.3, lat: 51.5, gpsM: 3920, baroM: 3890 },
      { sec: 120, lon: -109.2, lat: 51.5, gpsM: 3960, baroM: 3910 },
      { sec: 180, lon: -109.1, lat: 51.5, gpsM: 3500, baroM: 3480 },
    ];
    const report = auditTrackCompliance(makeTrack(pts), TEST_AIRSPACE, {
      dayMode: "weekend",
      isTow: false,
    });
    expect(report.airspace.classBCompliant).toBe(false);
    expect(report.airspace.maxClassBExcursionGpsM).toBe(150);
    expect(report.airspace.maxClassBExcursionBaroM).toBe(100);
    expect(report.airspace.secondsAboveClassB).toBe(120);
    expect(report.checks.find((c) => c.id === "class-b-ceiling")?.status).toBe("fail");
  });

  it("catches >1,000 m AGL tow release violation", () => {
    const pts = [];
    for (let s = 0; s <= 300; s += 10) {
      pts.push({ sec: s, lon: -109.42 + s * 0.0001, lat: 51.47, gpsM: 685 + (s / 300) * 1150 });
    }
    for (let s = 310; s <= 600; s += 10) {
      pts.push({
        sec: s,
        lon: -109.39 + (s - 300) * 0.0002,
        lat: 51.47,
        gpsM: 1835 - (s - 300) * 1.2,
      });
    }
    const report = auditTrackCompliance(makeTrack(pts), TEST_AIRSPACE, {
      dayMode: "weekend",
      launchGroundElevationM: 685,
      isTow: true,
    });
    expect(report.towRelease.detected).toBe(true);
    expect(report.towRelease.releaseAglM).toBeCloseTo(1150, 0);
    expect(report.towRelease.compliant).toBe(false);
    expect(report.checks.find((c) => c.id === "tow-release")?.status).toBe("fail");
    expect(report.overallStatus).toBe("fail");
  });

  it("enforces 400 m HPAC/FAI closed-circuit closure vs XContest 5% gap", () => {
    const track = makeTrack([
      { sec: 0, lon: -122.8, lat: 50.32, gpsM: 1500 },
      { sec: 3600, lon: -122.8, lat: 50.32, gpsM: 1200 },
    ]);
    const faiClosed: XcRouteOverlay = {
      flightId: "audit-track",
      routeType: "Closed FAI",
      distanceKm: 185,
      points: 296,
      turnpoints: [],
      legs: [],
      closingGap: {
        from: [-122.8, 50.32, 1500],
        to: [-122.802, 50.32, 1450],
        distanceKm: 0.25,
      },
      closingGapM: 250,
      fai400mClosed: true,
    };
    const xcontestOnly: XcRouteOverlay = {
      ...faiClosed,
      closingGap: {
        from: [-122.8, 50.32, 1500],
        to: [-122.85, 50.32, 1450],
        distanceKm: 3.5,
      },
      closingGapM: 3500,
      fai400mClosed: false,
    };

    const passReport = auditTrackCompliance(track, TEST_AIRSPACE, {
      isTow: false,
      xcOverlay: faiClosed,
    });
    expect(passReport.closure.applicable).toBe(true);
    expect(passReport.closure.closed).toBe(true);
    expect(passReport.checks.find((c) => c.id === "fai-closure")?.status).toBe("pass");

    const failReport = auditTrackCompliance(track, TEST_AIRSPACE, {
      isTow: false,
      xcOverlay: xcontestOnly,
    });
    expect(failReport.closure.applicable).toBe(true);
    expect(failReport.closure.closed).toBe(false);
    expect(failReport.closure.gapM).toBe(3500);
    expect(failReport.checks.find((c) => c.id === "fai-closure")?.status).toBe("fail");
  });

  it("detects 49th parallel US border crossing, National Park overflight, and post-civil-dusk landing", () => {
    expect(checkUsBorder(48.95, -109.5)).toContain("49th parallel");
    expect(checkUsBorder(49.05, -109.5)).toBeNull();

    const startMs = Date.UTC(2027, 5, 22, 4, 15, 0);
    const track = makeTrack(
      [
        { sec: 0, lon: -107.5, lat: 49.4, gpsM: 1800 },
        { sec: 1800, lon: -107.5, lat: 49.15, gpsM: 1600 },
        { sec: 3600, lon: -107.5, lat: 48.92, gpsM: 900 },
      ],
      startMs,
    );
    const report = auditTrackCompliance(track, TEST_AIRSPACE, { isTow: false });
    expect(report.airspace.usBorderCrossed).toBe(true);
    expect(report.airspace.landingInUs).toBe(true);
    expect(report.airspace.parksOverflown).toContain("GRASSLANDS NATIONAL PARK OF CANADA");
    expect(report.civilTwilight.compliant).toBe(false);
    expect(report.civilTwilight.marginMin).toBeLessThan(0);
    expect(report.checks.find((c) => c.id === "us-border")?.status).toBe("fail");
    expect(report.checks.find((c) => c.id === "national-parks")?.status).toBe("warn");
    expect(report.checks.find((c) => c.id === "civil-twilight")?.status).toBe("fail");
  });

  it("recognizes Yukon summer solstice polar civil twilight as compliant", () => {
    const startMs = Date.UTC(2027, 5, 22, 8, 0, 0);
    const track = makeTrack(
      [
        { sec: 0, lon: -135.05, lat: 60.72, gpsM: 1500 },
        { sec: 600, lon: -135.05, lat: 60.75, gpsM: 800 },
      ],
      startMs,
    );
    const report = auditTrackCompliance(track, TEST_AIRSPACE, { isTow: false });
    expect(report.civilTwilight.polarTwilight).toBe(true);
    expect(report.civilTwilight.compliant).toBe(true);
  });
});
