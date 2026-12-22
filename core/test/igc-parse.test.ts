import { describe, expect, it } from "vitest";
import { IgcParseError, extractIgcFixes, parseIgcToTrackFile } from "../src/igc-parse.js";

function pad(value: number, width: number): string {
  return String(Math.floor(Math.abs(value))).padStart(width, "0");
}

function formatIgcLat(lat: number): string {
  const hemi = lat >= 0 ? "N" : "S";
  const totalThousandths = Math.round(Math.abs(lat) * 60_000);
  const deg = Math.floor(totalThousandths / 60_000);
  const rem = totalThousandths % 60_000;
  const wholeMin = Math.floor(rem / 1000);
  const thousandths = rem % 1000;
  return `${pad(deg, 2)}${pad(wholeMin, 2)}${pad(thousandths, 3)}${hemi}`;
}

function formatIgcLon(lon: number): string {
  const hemi = lon >= 0 ? "E" : "W";
  const totalThousandths = Math.round(Math.abs(lon) * 60_000);
  const deg = Math.floor(totalThousandths / 60_000);
  const rem = totalThousandths % 60_000;
  const wholeMin = Math.floor(rem / 1000);
  const thousandths = rem % 1000;
  return `${pad(deg, 3)}${pad(wholeMin, 2)}${pad(thousandths, 3)}${hemi}`;
}

function bRecord(
  utcSeconds: number,
  lat: number,
  lon: number,
  baroM: number,
  gpsM: number,
  valid: "A" | "V" = "A",
): string {
  const wrapped = ((utcSeconds % 86400) + 86400) % 86400;
  const hh = Math.floor(wrapped / 3600);
  const mm = Math.floor((wrapped % 3600) / 60);
  const ss = wrapped % 60;
  const baroStr = baroM < 0 ? `-${pad(-baroM, 4)}` : pad(baroM, 5);
  const gpsStr = gpsM < 0 ? `-${pad(-gpsM, 4)}` : pad(gpsM, 5);
  return `B${pad(hh, 2)}${pad(mm, 2)}${pad(ss, 2)}${formatIgcLat(lat)}${formatIgcLon(lon)}${valid}${baroStr}${gpsStr}`;
}

describe("parseIgcToTrackFile", () => {
  it("parses headers, fixes, baro channel, logged wind, and G-records into FlightTrackFile v2", () => {
    const startSec = 18 * 3600;
    const lines = [
      "AXCT001",
      "HFDTE210627",
      "HFPLTPILOTINCHARGE:Justin Watts",
      "HFGTYGLIDERTYPE:Ozone Enzo 3",
      "HFGIDGLIDERID:C-PGXC",
      "HFSITSITE:Fairmount SK",
      "J020810WDI1113WSP",
    ];
    for (let i = 0; i < 60; i += 1) {
      const sec = startSec + i * 10;
      const lat = 51.47 + i * 0.001;
      const lon = -109.42 + i * 0.002;
      const gpsM = 700 + i * 20;
      const baroM = 690 + i * 20;
      lines.push(bRecord(sec, lat, lon, baroM, gpsM));
      if (i % 10 === 0) {
        const hh = Math.floor(sec / 3600);
        const mm = Math.floor((sec % 3600) / 60);
        const ss = sec % 60;
        lines.push(`K${pad(hh, 2)}${pad(mm, 2)}${pad(ss, 2)}315024`);
      }
    }
    lines.push("GABC1234567890ABCDEF", "G9876543210FEDCBA000");

    const parsed = parseIgcToTrackFile(lines.join("\n"), "sk-test");
    expect(parsed.track.version).toBe(2);
    expect(parsed.track.id).toBe("sk-test");
    expect(parsed.track.seconds).toHaveLength(60);
    expect(parsed.track.seconds[0]).toBe(0);
    expect(parsed.track.seconds.at(-1)).toBe(590);
    expect(parsed.track.altitudesBaro).not.toBeNull();
    expect(parsed.track.altitudesBaro![0]).toBe(690);
    expect(parsed.track.altitudes[0]).toBe(700);
    expect(parsed.track.wind).not.toBeNull();
    expect(parsed.track.wind!.fromDeg[0]).toBe(315);
    expect(parsed.track.wind!.speedKmh[0]).toBe(24);

    expect(parsed.metadata).toMatchObject({
      pilot: "Justin Watts",
      glider: "Ozone Enzo 3",
      gliderId: "C-PGXC",
      date: "2027-06-21",
      site: "Fairmount SK",
      hasGRecord: true,
      gRecordLineCount: 2,
      fixCount: 60,
      trackFixCount: 60,
      hasBaroAltitude: true,
      midnightRolloverCount: 0,
    });
    expect(parsed.summary.maxAltitudeM).toBe(1880);
    expect(parsed.summary.trackKm).toBeGreaterThan(5);
  });

  it("handles UTC midnight rollover smoothly with strictly increasing seconds", () => {
    const lines = ["AXCT002", "HFDTE210627", "HFPLTPILOTINCHARGE:Prairie Pilot"];
    const startSec = 23 * 3600 + 50 * 60;
    for (let i = 0; i <= 180; i += 1) {
      const sec = startSec + i * 10;
      lines.push(bRecord(sec, 51.5 + i * 0.0005, -109.4 + i * 0.001, 1400 + i * 2, 1420 + i * 2));
    }
    const parsed = parseIgcToTrackFile(lines.join("\n"), "midnight-wrap");
    expect(parsed.metadata.midnightRolloverCount).toBe(1);
    expect(parsed.track.seconds[0]).toBe(0);
    expect(parsed.track.seconds.at(-1)).toBe(1800);
    for (let i = 1; i < parsed.track.seconds.length; i += 1) {
      expect(parsed.track.seconds[i]).toBeGreaterThan(parsed.track.seconds[i - 1]);
    }
  });

  it("disables baro channel cleanly when a GPS-only logger writes flat zero pressure altitudes", () => {
    const lines = ["AXCT003", "HFDTE210627"];
    const startSec = 17 * 3600;
    for (let i = 0; i < 30; i += 1) {
      lines.push(
        bRecord(startSec + i * 10, 50.3 + i * 0.001, -122.8 + i * 0.001, 0, 1200 + i * 25),
      );
    }
    const parsed = parseIgcToTrackFile(lines.join("\n"), "zero-baro");
    expect(parsed.metadata.hasBaroAltitude).toBe(false);
    expect(parsed.track.altitudesBaro).toBeNull();
    expect(parsed.track.altitudes[0]).toBe(1200);
    expect(parsed.track.altitudes.at(-1)).toBe(1925);
  });

  it("bridges isolated zero baro sensor dropouts without creating fake altitude spikes", () => {
    const lines = ["AXCT004", "HFDTE210627"];
    const startSec = 17 * 3600;
    for (let i = 0; i < 20; i += 1) {
      const baro = i === 10 ? 0 : 1500 + i * 10;
      lines.push(bRecord(startSec + i * 10, 50.3 + i * 0.001, -122.8, baro, 1520 + i * 10));
    }
    const parsed = parseIgcToTrackFile(lines.join("\n"), "dropout-baro");
    expect(parsed.metadata.hasBaroAltitude).toBe(true);
    expect(parsed.track.altitudesBaro).not.toBeNull();
    expect(parsed.track.altitudesBaro![10]).toBe(1600);
  });

  it("throws IgcParseError when fewer than 2 valid fixes are present", () => {
    expect(() => parseIgcToTrackFile("AXCT005\nHFDTE210627\n")).toThrow(IgcParseError);
  });

  it("extracts raw fixes, pressure-altitude flag, and rollover count via extractIgcFixes", () => {
    const lines = ["AXCT006", "HFDTE210627"];
    const startSec = 17 * 3600;
    for (let i = 0; i < 10; i += 1) {
      lines.push(
        bRecord(
          startSec + i * 10,
          49.5 + i * 0.001,
          -117.3 + i * 0.001,
          1200 + i * 5,
          1210 + i * 5,
        ),
      );
    }
    const extracted = extractIgcFixes(lines.join("\n"));
    expect(extracted.fixes).toHaveLength(10);
    expect(extracted.hasPressureAltitude).toBe(true);
    expect(extracted.midnightRolloverCount).toBe(0);
    expect(extracted.fixes[0].altitude).toBe(1210);
  });
});
