/**
 * Deterministic multi-thermal foothills-to-prairie IGC generator and matching
 * sample OpenAir airspace for the xc.azohra.com playground.
 */

function pad(n: number, width: number): string {
  return String(Math.max(0, Math.round(n))).padStart(width, "0");
}

function formatIgcLat(lat: number): string {
  const hemi = lat >= 0 ? "N" : "S";
  const abs = Math.abs(lat);
  const deg = Math.floor(abs);
  const min = (abs - deg) * 60;
  const wholeMin = Math.floor(min);
  const fracMin = Math.round((min - wholeMin) * 1000);
  const carryMin = fracMin === 1000 ? wholeMin + 1 : wholeMin;
  const finalFrac = fracMin === 1000 ? 0 : fracMin;
  const carryDeg = carryMin === 60 ? deg + 1 : deg;
  const finalMin = carryMin === 60 ? 0 : carryMin;
  return `${pad(carryDeg, 2)}${pad(finalMin, 2)}${pad(finalFrac, 3)}${hemi}`;
}

function formatIgcLon(lon: number): string {
  const hemi = lon >= 0 ? "E" : "W";
  const abs = Math.abs(lon);
  const deg = Math.floor(abs);
  const min = (abs - deg) * 60;
  const wholeMin = Math.floor(min);
  const fracMin = Math.round((min - wholeMin) * 1000);
  const carryMin = fracMin === 1000 ? wholeMin + 1 : wholeMin;
  const finalFrac = fracMin === 1000 ? 0 : fracMin;
  const carryDeg = carryMin === 60 ? deg + 1 : deg;
  const finalMin = carryMin === 60 ? 0 : carryMin;
  return `${pad(carryDeg, 3)}${pad(finalMin, 2)}${pad(finalFrac, 3)}${hemi}`;
}

function formatUtc(totalSeconds: number): string {
  const s = Math.floor(totalSeconds) % 86400;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${pad(h, 2)}${pad(m, 2)}${pad(sec, 2)}`;
}

interface FlightPhase {
  kind: "thermal" | "glide";
  durationSec: number;
  climbMs?: number;
  turnDirection?: 1 | -1;
  headingDeg?: number;
  airspeedMs?: number;
  sinkMs?: number;
}

const PHASES: readonly FlightPhase[] = [
  // Launch glide off the foothills ridge (Moose Mountain / Elbow Valley)
  { kind: "glide", durationSec: 160, headingDeg: 58, airspeedMs: 11.2, sinkMs: 1.05 },
  // Thermal 1: 15 full right-hand turns in a foothills trigger
  { kind: "thermal", durationSec: 360, climbMs: 2.35, turnDirection: 1 },
  // Glide 1: northeast along the foothills bench toward the northern turnpoint
  { kind: "glide", durationSec: 860, headingDeg: 54, airspeedMs: 12.6, sinkMs: 1.15 },
  // Thermal 2: 18 left-hand turns climbing to ~3,030 m beneath the 3,200 m Class C shelf
  { kind: "thermal", durationSec: 432, climbMs: 2.75, turnDirection: -1 },
  // Glide 2: southeast leg beneath the Class C shelf onto the plains
  { kind: "glide", durationSec: 920, headingDeg: 116, airspeedMs: 13.0, sinkMs: 1.25 },
  // Thermal 3: 16 right-hand turns in a mid-afternoon prairie cumulus
  { kind: "thermal", durationSec: 384, climbMs: 2.25, turnDirection: 1 },
  // Glide 3: northeast leg passing south of the CTR and north of the CYR training box
  { kind: "glide", durationSec: 920, headingDeg: 62, airspeedMs: 12.6, sinkMs: 1.25 },
  // Thermal 4: 14 left-hand turns in a late-afternoon climb
  { kind: "thermal", durationSec: 336, climbMs: 1.85, turnDirection: -1 },
  // Final glide southeast to prairie landing field
  { kind: "glide", durationSec: 920, headingDeg: 114, airspeedMs: 12.8, sinkMs: 1.26 },
];

/**
 * Generates a realistic ~72 km multi-thermal IGC track with 2-second fixes,
 * smooth 24-second helical thermals (12 fixes per turn, 42 m turn radius),
 * downwind drift, and both barometric and GNSS altitude channels.
 */
export function buildSampleRidgePrairieIgc(): string {
  const lines: string[] = [
    "AXCA001",
    "HFDTE120726",
    "HFFXA015",
    "HFPLTPILOTINCHARGE:Demo Pilot",
    "HFGTYGLIDERTYPE:Azohra Demo EN-C",
    "HFGIDGLIDERID:XC-DEMO",
    "HFDTM100GPSDATUM:WGS-84",
    "HFRFWFIRMWAREVERSION:1.0",
    "HFCCLCOMPETITIONCLASS:Sport",
  ];

  let lat = 51.02;
  let lon = -114.92;
  let altM = 2150;
  let tSec = 17 * 3600 + 30 * 60; // 17:30 UTC (11:30 MDT, Sunday 2026-07-12)
  const dt = 2;

  // Ambient WSW wind (from 252 deg at 18 km/h -> blowing toward 72 deg at 5.0 m/s)
  const windTowardRad = (72 * Math.PI) / 180;
  const windNorthMs = 5.0 * Math.cos(windTowardRad);
  const windEastMs = 5.0 * Math.sin(windTowardRad);

  const circlePeriodSec = 24;
  const circleRadiusM = 42; // 2*pi*42 / 24 = 11.0 m/s (~39.6 km/h circling speed)
  const metersPerDegLat = 111_132;
  let lastHeadingDeg = 74;

  const pushFix = () => {
    const baroAlt = Math.max(900, Math.round(altM - 22));
    const gnssAlt = Math.max(920, Math.round(altM));
    lines.push(
      `B${formatUtc(tSec)}${formatIgcLat(lat)}${formatIgcLon(lon)}A${pad(baroAlt, 5)}${pad(gnssAlt, 5)}`,
    );
  };

  pushFix();

  for (const phase of PHASES) {
    const steps = Math.floor(phase.durationSec / dt);
    if (phase.kind === "thermal") {
      const dir = phase.turnDirection ?? 1;
      // Align entry tangent with the incoming glide heading so the glider banks smoothly
      // into the helix without a sharp position kink.
      const headingRad = (lastHeadingDeg * Math.PI) / 180;
      let orbitAngle = dir > 0 ? headingRad - Math.PI / 2 : headingRad + Math.PI / 2;

      for (let i = 0; i < steps; i++) {
        tSec += dt;
        const metersPerDegLon = 111_320 * Math.cos((lat * Math.PI) / 180);
        const prevEast = Math.sin(orbitAngle) * circleRadiusM;
        const prevNorth = Math.cos(orbitAngle) * circleRadiusM;
        orbitAngle += (dir * 2 * Math.PI * dt) / circlePeriodSec;
        const nextEast = Math.sin(orbitAngle) * circleRadiusM;
        const nextNorth = Math.cos(orbitAngle) * circleRadiusM;

        const dEast = nextEast - prevEast + windEastMs * dt;
        const dNorth = nextNorth - prevNorth + windNorthMs * dt;
        lat += dNorth / metersPerDegLat;
        lon += dEast / metersPerDegLon;

        // Slight zero-mean vario modulation inside the core while staying under the 3,200 m shelf
        const pulse = 1.0 + 0.08 * Math.sin((i * 2 * Math.PI) / 18);
        altM = Math.min(3080, altM + (phase.climbMs ?? 2.0) * pulse * dt);
        pushFix();
      }
    } else {
      const headingDeg = phase.headingDeg ?? 80;
      lastHeadingDeg = headingDeg;
      const rad = (headingDeg * Math.PI) / 180;
      const speed = phase.airspeedMs ?? 12;

      for (let i = 0; i < steps; i++) {
        tSec += dt;
        const metersPerDegLon = 111_320 * Math.cos((lat * Math.PI) / 180);
        const dEast = (speed * Math.sin(rad) + windEastMs) * dt;
        const dNorth = (speed * Math.cos(rad) + windNorthMs) * dt;
        lat += dNorth / metersPerDegLat;
        lon += dEast / metersPerDegLon;
        altM = Math.max(1080, altM - (phase.sinkMs ?? 1.25) * dt);
        pushFix();
      }
    }
  }

  return `${lines.join("\r\n")}\r\n`;
}

export const SAMPLE_SHELF_FLOOR_M = 3200;

/**
 * Sample OpenAir airspace covering the foothills-to-prairie corridor:
 * - A high Class C shelf overhead (3,200 m -> 5,500 m MSL) that the sample
 *   flight safely stays beneath.
 * - A downwind Class D control zone (GND -> 2,400 m MSL) to the north.
 * - A restricted training box (GND -> 3,800 m MSL) to the south.
 */
export const SAMPLE_CORRIDOR_OPENAIR = `* Sample foothills-to-prairie airspace corridor for xc.azohra.com playground
AC C
AN METRO TERMINAL SHELF
AL 3200m MSL
AH 5500m MSL
DP 51:04:00 N 114:38:00 W
DP 51:20:00 N 114:38:00 W
DP 51:20:00 N 113:55:00 W
DP 51:04:00 N 113:55:00 W
DP 51:04:00 N 114:38:00 W

AC D
AN REGIONAL CTR
AL GND
AH 2400m MSL
V X=51:16:00 N 114:06:00 W
DC 5.0

AC R
AN CYR-DEMO TRAINING BOX
AL GND
AH 3800m MSL
DP 50:54:00 N 114:16:00 W
DP 51:02:00 N 114:16:00 W
DP 51:02:00 N 113:56:00 W
DP 50:54:00 N 113:56:00 W
DP 50:54:00 N 114:16:00 W
`;
