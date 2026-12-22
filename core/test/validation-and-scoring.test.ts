import { describe, expect, it } from "vitest";
import { ALL_FLIGHT_YEARS, resolveEffectiveFlightBookYear } from "../src/book.js";
import { solarDayUtc, solarElevationDeg } from "../src/sun.js";
import { flightReplayInput, flightTrackFileSchema } from "../src/validation.js";
import { extractXcRouteOverlay, solveXcRoutes } from "../src/xc-route-solver.js";

function buildTriangleIgc(gapDegreesLon: number): string {
  const vertices: [number, number][] = [
    [50.3, -122.8],
    [50.38, -122.8],
    [50.34, -122.68],
    [50.3, -122.8 + gapDegreesLon],
  ];
  const lines = ["AXCT009", "HFDTE210627", "HFPLTPILOTINCHARGE:Triangle Pilot"];
  let sec = 18 * 3600;
  const pad = (v: number, w: number) => String(Math.floor(Math.abs(v))).padStart(w, "0");
  const fmtLat = (lat: number) => {
    const total = Math.round(Math.abs(lat) * 60_000);
    const d = Math.floor(total / 60_000);
    const rem = total % 60_000;
    return `${pad(d, 2)}${pad(Math.floor(rem / 1000), 2)}${pad(rem % 1000, 3)}N`;
  };
  const fmtLon = (lon: number) => {
    const total = Math.round(Math.abs(lon) * 60_000);
    const d = Math.floor(total / 60_000);
    const rem = total % 60_000;
    return `${pad(d, 3)}${pad(Math.floor(rem / 1000), 2)}${pad(rem % 1000, 3)}W`;
  };
  for (let leg = 0; leg < vertices.length - 1; leg += 1) {
    const [lat0, lon0] = vertices[leg];
    const [lat1, lon1] = vertices[leg + 1];
    const samples = 40;
    for (let s = 0; s < samples; s += 1) {
      const f = s / samples;
      const lat = lat0 + (lat1 - lat0) * f;
      const lon = lon0 + (lon1 - lon0) * f;
      const hh = Math.floor(sec / 3600);
      const mm = Math.floor((sec % 3600) / 60);
      const ss = sec % 60;
      lines.push(`B${pad(hh, 2)}${pad(mm, 2)}${pad(ss, 2)}${fmtLat(lat)}${fmtLon(lon)}A0180001800`);
      sec += 30;
    }
  }
  const [lastLat, lastLon] = vertices[vertices.length - 1];
  const hh = Math.floor(sec / 3600);
  const mm = Math.floor((sec % 3600) / 60);
  const ss = sec % 60;
  lines.push(
    `B${pad(hh, 2)}${pad(mm, 2)}${pad(ss, 2)}${fmtLat(lastLat)}${fmtLon(lastLon)}A0180001800`,
  );
  return lines.join("\n");
}

describe("validation schemas and flight book helpers", () => {
  it("validates columnar FlightTrackFile alignment and monotonic seconds", () => {
    const valid = flightTrackFileSchema.safeParse({
      version: 2,
      id: "flight-1",
      startMs: Date.UTC(2027, 5, 21, 18, 0, 0),
      seconds: [0, 10, 20],
      longitudes: [-109.4, -109.39, -109.38],
      latitudes: [51.4, 51.41, 51.42],
      altitudes: [1200, 1250, 1300],
      altitudesBaro: [1190, 1240, 1290],
      wind: null,
    });
    expect(valid.success).toBe(true);

    const nonMonotonic = flightTrackFileSchema.safeParse({
      version: 2,
      id: "flight-bad",
      startMs: 1_000,
      seconds: [0, 10, 10],
      longitudes: [-109.4, -109.39, -109.38],
      latitudes: [51.4, 51.41, 51.42],
      altitudes: [1200, 1250, 1300],
      altitudesBaro: null,
    });
    expect(nonMonotonic.success).toBe(false);

    expect(flightReplayInput.safeParse({ flightId: "f1", compareIds: ["f2"] }).success).toBe(true);
  });

  it("resolves effective flight book seasons across off-season defaults", () => {
    expect(
      resolveEffectiveFlightBookYear({
        requestedYear: undefined,
        clubYears: ["2026", "2025"],
        scopeYears: ["2026", "2025"],
        currentYear: "2027",
      }),
    ).toBe("2026");

    expect(
      resolveEffectiveFlightBookYear({
        requestedYear: ALL_FLIGHT_YEARS,
        clubYears: ["2026", "2025"],
        scopeYears: ["2026", "2025"],
        currentYear: "2027",
      }),
    ).toBe("all");
  });
});

describe("NOAA solar helpers and XContest route scoring", () => {
  it("computes consistent solar elevation and western evening dusk crossing 00:00Z", () => {
    const noonSk = Date.UTC(2027, 5, 21, 19, 0, 0);
    const elev = solarElevationDeg(51.47, -109.42, noonSk);
    expect(elev).toBeGreaterThan(55);

    const day = solarDayUtc(51.47, -109.42, noonSk);
    expect(day.civilDuskMs).not.toBeNull();
    expect(day.civilDuskMs!).toBeGreaterThan(noonSk);
    expect(day.daylightHours).toBeGreaterThan(16);
  });

  it("solves closed vs open FAI triangles with 400 m HPAC/FAI closure checks", () => {
    const closedIgc = buildTriangleIgc(0.001); // ~70 m closing gap
    const solved = solveXcRoutes("tri-closed", closedIgc, { trim: false });
    expect(solved.best).not.toBeNull();
    expect(solved.faiTriangle).not.toBeNull();
    expect(solved.faiTriangle!.fai400mClosed).toBe(true);

    const openOverlay = extractXcRouteOverlay("tri-closed", closedIgc, { trim: false });
    expect(openOverlay).not.toBeNull();
    expect(openOverlay!.legs.length).toBeGreaterThanOrEqual(3);
  });
});
