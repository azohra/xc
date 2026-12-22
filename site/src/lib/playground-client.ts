import {
  auditTrackCompliance,
  parseOpenAir,
  type AirspaceDayMode,
  type AirspaceHoverInfo,
  type AirspaceZoneCollection,
} from "@azohra/xc.airspace";
import { generateFilteredOpenAir } from "@azohra/xc.airspace/openair";
import {
  analyzeFlight,
  computeGlideStats,
  createReplay,
  createReplayClock,
  formatAltitude,
  formatCompactFlightDuration,
  formatKm,
  formatSpeed,
  formatVario,
  haversineKm,
  performanceRuns,
  rgbCss,
  type FlightAnalysis,
  type FlightTrackFile,
  type InstrumentTask,
  type InstrumentTurnpoint,
  type Replay,
  type ReplayCameraMode,
  type ReplayClock,
  type XcRouteOverlay,
} from "@azohra/xc.core";
import { parseIgcToTrackFile, type ParsedIgcFlight } from "@azohra/xc.core/igc";
import { generateCup, generateXctsk } from "@azohra/xc.core/instruments";
import { extractXcRouteOverlay } from "@azohra/xc.core/scoring";
import type {
  FlightReplayScene,
  OpenReplayMapStyleId,
  ReplaySceneState,
  ReplayTheme,
} from "@azohra/xc.replay/scene";
import {
  SAMPLE_CORRIDOR_OPENAIR,
  SAMPLE_SHELF_FLOOR_M,
  buildSampleRidgePrairieIgc,
} from "./sample-flight";

interface ActiveFlightState {
  label: string;
  parsed: ParsedIgcFlight;
  analysis: FlightAnalysis;
  bestRoute: XcRouteOverlay | null;
  dayMode: AirspaceDayMode;
  task: InstrumentTask;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function triggerDownload(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function metricCard(label: string, value: string, sub: string): string {
  return `<div class="pg-metric">
    <div class="pg-metric__label">${escapeHtml(label)}</div>
    <div class="pg-metric__value">${escapeHtml(value)}</div>
    <div class="pg-metric__sub">${escapeHtml(sub)}</div>
  </div>`;
}

function hasWebGl2(): boolean {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function currentTheme(): ReplayTheme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function trackOverlapsSampleCorridor(track: FlightTrackFile): boolean {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (let i = 0; i < track.latitudes.length; i++) {
    const lat = track.latitudes[i] ?? 0;
    const lon = track.longitudes[i] ?? 0;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }
  return maxLat >= 50.85 && minLat <= 51.4 && maxLon >= -115.2 && minLon <= -113.7;
}

function buildInstrumentTask(
  label: string,
  track: FlightTrackFile,
  analysis: FlightAnalysis,
  bestRoute: XcRouteOverlay | null,
): InstrumentTask {
  const baseName = label.replace(/\.igc$/i, "");
  const turnpoints: InstrumentTurnpoint[] = [];

  if (bestRoute && bestRoute.turnpoints.length >= 2) {
    bestRoute.turnpoints.forEach((tp, idx) => {
      const isFirst = idx === 0;
      const isLast = idx === bestRoute.turnpoints.length - 1;
      turnpoints.push({
        name: tp.label,
        latitude: tp.lngLat[1],
        longitude: tp.lngLat[0],
        elevationM: tp.altitudeM ?? 1200,
        radiusM: 400,
        type: isFirst ? "TAKEOFF" : isLast ? "GOAL" : "TURNPOINT",
      });
    });
  } else {
    const lastIdx = Math.max(0, track.seconds.length - 1);
    turnpoints.push({
      name: "Launch",
      latitude: track.latitudes[0] ?? 0,
      longitude: track.longitudes[0] ?? 0,
      elevationM: track.altitudes[0] ?? 0,
      radiusM: 400,
      type: "TAKEOFF",
    });

    const topClimbs = [...analysis.climbs]
      .sort((a, b) => b.gainM - a.gainM)
      .slice(0, 3)
      .sort((a, b) => a.startIndex - b.startIndex);
    topClimbs.forEach((climb, idx) => {
      turnpoints.push({
        name: `TP${idx + 1}`,
        latitude: track.latitudes[climb.topIndex] ?? 0,
        longitude: track.longitudes[climb.topIndex] ?? 0,
        elevationM: Math.round(climb.topM),
        radiusM: 400,
        type: "TURNPOINT",
      });
    });

    if (lastIdx > 0) {
      turnpoints.push({
        name: "Landing",
        latitude: track.latitudes[lastIdx] ?? 0,
        longitude: track.longitudes[lastIdx] ?? 0,
        elevationM: track.altitudes[lastIdx] ?? 0,
        radiusM: 400,
        type: "GOAL",
      });
    }
  }

  return {
    name: bestRoute ? `${baseName} (${bestRoute.routeType})` : baseName,
    country: "CA",
    turnpoints,
  };
}

function extractExteriorRings(airspace: AirspaceZoneCollection): Array<{
  name: string;
  zoneClass: string;
  floorM: number;
  ceilingM: number;
  ring: number[][];
}> {
  const out: Array<{
    name: string;
    zoneClass: string;
    floorM: number;
    ceilingM: number;
    ring: number[][];
  }> = [];
  for (const f of airspace.features) {
    if (f.geometry.type === "Polygon") {
      const ring = f.geometry.coordinates[0];
      if (ring && ring.length >= 3) {
        out.push({
          name: f.properties.name,
          zoneClass: f.properties.zoneClass,
          floorM: f.properties.floorM,
          ceilingM: f.properties.ceilingM,
          ring,
        });
      }
    } else if (f.geometry.type === "MultiPolygon") {
      for (const poly of f.geometry.coordinates) {
        const ring = poly[0];
        if (ring && ring.length >= 3) {
          out.push({
            name: f.properties.name,
            zoneClass: f.properties.zoneClass,
            floorM: f.properties.floorM,
            ceilingM: f.properties.ceilingM,
            ring,
          });
        }
      }
    }
  }
  return out;
}

function renderIgcBarogramSvg(
  track: FlightTrackFile,
  runs: ReturnType<typeof performanceRuns>,
  shelfFloorM: number | null,
): string {
  const w = 680;
  const h = 230;
  const padL = 48;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const n = track.seconds.length;
  if (n < 2) {
    return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Empty barogram"></svg>`;
  }

  const t0 = track.seconds[0] ?? 0;
  const t1 = Math.max(t0 + 1, track.seconds[n - 1] ?? 1);
  let minAlt = Infinity;
  let maxAlt = -Infinity;
  let peakIdx = 0;
  for (let i = 0; i < n; i++) {
    const a = track.altitudes[i] ?? 0;
    if (a < minAlt) minAlt = a;
    if (a > maxAlt) {
      maxAlt = a;
      peakIdx = i;
    }
  }
  const yMin = Math.floor(Math.max(0, minAlt - 150) / 250) * 250;
  const topTarget = shelfFloorM !== null ? Math.max(maxAlt + 200, shelfFloorM + 250) : maxAlt + 200;
  const yMax = Math.ceil(topTarget / 250) * 250;
  const ySpan = Math.max(250, yMax - yMin);

  const xOf = (sec: number) => padL + ((sec - t0) / (t1 - t0)) * plotW;
  const yOf = (alt: number) => padT + (1 - (alt - yMin) / ySpan) * plotH;

  const gridParts: string[] = [];
  const stepAlt = ySpan > 2500 ? 1000 : 500;
  for (let a = Math.ceil(yMin / stepAlt) * stepAlt; a <= yMax; a += stepAlt) {
    const y = yOf(a).toFixed(1);
    gridParts.push(
      `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="var(--rule)" stroke-width="0.9" />`,
      `<text x="${padL - 6}" y="${(Number(y) + 3).toFixed(1)}" text-anchor="end" fill="var(--ink-mute)" font-family="var(--mono)" font-size="9.5">${a}m</text>`,
    );
  }

  const tickCount = 5;
  for (let k = 0; k <= tickCount; k++) {
    const sec = t0 + ((t1 - t0) * k) / tickCount;
    const x = xOf(sec).toFixed(1);
    const label = formatCompactFlightDuration(sec - t0);
    const anchor = k === 0 ? "start" : k === tickCount ? "end" : "middle";
    gridParts.push(
      `<text x="${x}" y="${h - 8}" text-anchor="${anchor}" fill="var(--ink-mute)" font-family="var(--mono)" font-size="9.5">+${label}</text>`,
    );
  }

  const peakX = xOf(track.seconds[peakIdx] ?? t0);
  const peakY = yOf(maxAlt);

  let shelfMarkup = "";
  let shelfY: number | null = null;
  if (shelfFloorM !== null && shelfFloorM > yMin && shelfFloorM < yMax) {
    shelfY = yOf(shelfFloorM);
    const shelfOnLeft = peakX > w * 0.58 && Math.abs(peakY - shelfY) < 26;
    const labelX = shelfOnLeft ? padL + 6 : w - padR - 4;
    const labelAnchor = shelfOnLeft ? "start" : "end";
    shelfMarkup = `
      <rect x="${padL}" y="${padT}" width="${plotW}" height="${Math.max(0, shelfY - padT).toFixed(1)}" fill="color-mix(in srgb, var(--airspace-danger) 10%, transparent)" />
      <line x1="${padL}" y1="${shelfY.toFixed(1)}" x2="${w - padR}" y2="${shelfY.toFixed(1)}" stroke="var(--airspace-danger)" stroke-width="1.1" stroke-dasharray="5 3" />
      <text x="${labelX}" y="${Math.max(padT + 10, shelfY - 4).toFixed(1)}" text-anchor="${labelAnchor}" fill="var(--airspace-danger)" font-family="var(--mono)" font-size="9">CLASS C SHELF ${shelfFloorM} m</text>
    `;
  }

  const stride = Math.max(1, Math.floor(n / 300));
  const areaPts: string[] = [];
  for (let i = 0; i < n; i += stride) {
    areaPts.push(
      `${xOf(track.seconds[i] ?? 0).toFixed(1)},${yOf(track.altitudes[i] ?? 0).toFixed(1)}`,
    );
  }
  areaPts.push(`${xOf(t1).toFixed(1)},${yOf(track.altitudes[n - 1] ?? 0).toFixed(1)}`);
  const baseY = (padT + plotH).toFixed(1);
  const areaPath = `M${xOf(t0).toFixed(1)},${baseY} L${areaPts.join(" L")} L${xOf(t1).toFixed(1)},${baseY} Z`;

  const runPaths: string[] = [];
  for (const run of runs) {
    const step = Math.max(1, Math.floor((run.endIndex - run.startIndex) / 140));
    const pts: string[] = [];
    for (let i = run.startIndex; i <= run.endIndex; i += step) {
      pts.push(
        `${xOf(track.seconds[i] ?? 0).toFixed(1)},${yOf(track.altitudes[i] ?? 0).toFixed(1)}`,
      );
    }
    if (run.endIndex > run.startIndex) {
      pts.push(
        `${xOf(track.seconds[run.endIndex] ?? 0).toFixed(1)},${yOf(track.altitudes[run.endIndex] ?? 0).toFixed(1)}`,
      );
    }
    if (pts.length >= 2) {
      runPaths.push(
        `<polyline points="${pts.join(" ")}" fill="none" stroke="${rgbCss(run.rgb)}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />`,
      );
    }
  }

  const peakAnchor = peakX > w * 0.72 ? "end" : "start";
  const peakOffset = peakAnchor === "end" ? -7 : 7;
  const nearShelf = shelfY !== null && Math.abs(peakY - shelfY) < 16;
  const peakTextY = nearShelf
    ? Math.min(padT + plotH - 8, peakY + 14)
    : Math.max(padT + 10, peakY - 6);

  return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Flight altitude barogram coloured by climb and glide performance">
    ${gridParts.join("")}
    ${shelfMarkup}
    <path d="${areaPath}" fill="color-mix(in srgb, var(--accent) 10%, transparent)" />
    ${runPaths.join("")}
    <circle cx="${peakX.toFixed(1)}" cy="${peakY.toFixed(1)}" r="3.5" fill="var(--surface)" stroke="var(--accent)" stroke-width="2" />
    <text x="${(peakX + peakOffset).toFixed(1)}" y="${peakTextY.toFixed(1)}" text-anchor="${peakAnchor}" fill="var(--ink)" font-family="var(--mono)" font-size="9.5" font-weight="600">MAX ${Math.round(maxAlt)} m</text>
  </svg>`;
}

interface LabelBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function boxesOverlap(a: LabelBox, b: LabelBox): boolean {
  return !(a.x1 < b.x0 || a.x0 > b.x1 || a.y1 < b.y0 || a.y0 > b.y1);
}

function render2dMapSvg(options: {
  pathLonLat: ReadonlyArray<readonly [number, number]>;
  airspace: AirspaceZoneCollection | null;
  overlayRoute?: XcRouteOverlay | null;
  ariaLabel: string;
}): string {
  const w = 680;
  const h = 290;
  const pad = 26;

  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;

  const include = (lon: number, lat: number) => {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  };

  for (const [lon, lat] of options.pathLonLat) include(lon, lat);

  if (!Number.isFinite(minLon)) {
    return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${escapeHtml(options.ariaLabel)}"></svg>`;
  }

  const rings = options.airspace ? extractExteriorRings(options.airspace) : [];
  const nearRings = rings.filter(({ ring }) =>
    ring.some(
      ([lon, lat]) =>
        lon !== undefined &&
        lat !== undefined &&
        lon >= minLon - 0.35 &&
        lon <= maxLon + 0.35 &&
        lat >= minLat - 0.35 &&
        lat <= maxLat + 0.35,
    ),
  );
  for (const z of nearRings) {
    for (const pt of z.ring) {
      if (pt[0] !== undefined && pt[1] !== undefined) include(pt[0], pt[1]);
    }
  }

  const midLat = (minLat + maxLat) * 0.5;
  const cosLat = Math.max(0.2, Math.cos((midLat * Math.PI) / 180));
  const spanX = Math.max(0.08, (maxLon - minLon) * cosLat);
  const spanY = Math.max(0.08, maxLat - minLat);
  const availW = w - pad * 2;
  const availH = h - pad * 2;
  const scale = Math.min(availW / spanX, availH / spanY);
  const usedW = spanX * scale;
  const usedH = spanY * scale;
  const offX = pad + (availW - usedW) * 0.5;
  const offY = pad + (availH - usedH) * 0.5;

  const xOf = (lon: number) => offX + (lon - minLon) * cosLat * scale;
  const yOf = (lat: number) => offY + (maxLat - lat) * scale;

  // Reserve the bottom-left scale bar area so labels never sit on top of it
  const placedBoxes: LabelBox[] = [{ x0: 10, y0: h - 30, x1: 165, y1: h }];

  const zonePolys: string[] = [];
  const zoneLabels: string[] = [];
  for (const z of nearRings) {
    const pts = z.ring
      .filter((p): p is [number, number] => p[0] !== undefined && p[1] !== undefined)
      .map(([lon, lat]) => `${xOf(lon).toFixed(1)},${yOf(lat).toFixed(1)}`)
      .join(" ");
    const isGroundUp = z.floorM <= 50;
    const stroke = isGroundUp ? "var(--airspace-danger)" : "var(--airspace-caution)";
    const fill = isGroundUp
      ? "color-mix(in srgb, var(--airspace-danger) 14%, transparent)"
      : "color-mix(in srgb, var(--airspace-caution) 10%, transparent)";
    zonePolys.push(
      `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="1.2" />`,
    );

    const cx = z.ring.reduce((s, p) => s + (p[0] ?? 0), 0) / Math.max(1, z.ring.length);
    const cy = z.ring.reduce((s, p) => s + (p[1] ?? 0), 0) / Math.max(1, z.ring.length);
    const bandLabel = z.floorM <= 0 ? `GND–${z.ceilingM}m` : `${z.floorM}–${z.ceilingM}m`;
    const text = `${z.name} (${bandLabel})`;
    const estHalfW = text.length * 2.6 + 6;
    const lx = Math.max(estHalfW + 8, Math.min(w - estHalfW - 8, xOf(cx)));
    const ly = Math.max(16, Math.min(h - 14, yOf(cy)));
    const box: LabelBox = { x0: lx - estHalfW, y0: ly - 9, x1: lx + estHalfW, y1: ly + 4 };
    if (!placedBoxes.some((b) => boxesOverlap(b, box))) {
      placedBoxes.push(box);
      zoneLabels.push(
        `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="middle" fill="${stroke}" font-family="var(--mono)" font-size="8.2" font-weight="600">${escapeHtml(text)}</text>`,
      );
    }
  }

  const stride = Math.max(1, Math.floor(options.pathLonLat.length / 500));
  const trackPts: string[] = [];
  for (let i = 0; i < options.pathLonLat.length; i += stride) {
    const pt = options.pathLonLat[i];
    if (pt) trackPts.push(`${xOf(pt[0]).toFixed(1)},${yOf(pt[1]).toFixed(1)}`);
  }
  const lastPt = options.pathLonLat[options.pathLonLat.length - 1];
  if (lastPt) trackPts.push(`${xOf(lastPt[0]).toFixed(1)},${yOf(lastPt[1]).toFixed(1)}`);

  let xcMarkup = "";
  if (options.overlayRoute && options.overlayRoute.legs.length > 0) {
    const legLines = options.overlayRoute.legs
      .map(
        (leg) =>
          `<line x1="${xOf(leg.from[0]).toFixed(1)}" y1="${yOf(leg.from[1]).toFixed(1)}" x2="${xOf(leg.to[0]).toFixed(1)}" y2="${yOf(leg.to[1]).toFixed(1)}" stroke="var(--track-climb)" stroke-width="2.1" stroke-dasharray="6 3" />`,
      )
      .join("");

    const tpDots = options.overlayRoute.turnpoints
      .map((tp) => {
        const x = xOf(tp.lngLat[0]);
        const y = yOf(tp.lngLat[1]);
        const textW = tp.label.length * 5.8 + 8;
        const candidates: Array<{ dx: number; dy: number; anchor: "start" | "end" }> = [
          { dx: 7, dy: -8, anchor: "start" },
          { dx: 7, dy: 14, anchor: "start" },
          { dx: -7, dy: -8, anchor: "end" },
          { dx: -7, dy: 14, anchor: "end" },
          { dx: 7, dy: -20, anchor: "start" },
          { dx: 7, dy: 24, anchor: "start" },
        ];
        let chosen = candidates[0]!;
        let chosenBox: LabelBox | null = null;
        for (const cand of candidates) {
          const lx = x + cand.dx;
          const ly = y + cand.dy;
          const box: LabelBox =
            cand.anchor === "start"
              ? { x0: lx, y0: ly - 10, x1: lx + textW, y1: ly + 3 }
              : { x0: lx - textW, y0: ly - 10, x1: lx, y1: ly + 3 };
          const inBounds = box.x0 >= 8 && box.x1 <= w - 8 && box.y0 >= 8 && box.y1 <= h - 8;
          if (inBounds && !placedBoxes.some((b) => boxesOverlap(b, box))) {
            chosen = cand;
            chosenBox = box;
            break;
          }
        }
        const labelX = x + chosen.dx;
        const labelY = y + chosen.dy;
        if (chosenBox) placedBoxes.push(chosenBox);
        return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4.5" fill="var(--surface)" stroke="var(--track-climb)" stroke-width="2" />
          <text x="${labelX.toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="${chosen.anchor}" fill="var(--ink)" font-family="var(--mono)" font-size="9" font-weight="650">${escapeHtml(tp.label)}</text>`;
      })
      .join("");
    xcMarkup = legLines + tpDots;
  }

  const kmPerPx = 111.132 / scale;
  const rawKm = kmPerPx * 90;
  const niceKm =
    rawKm >= 100
      ? 100
      : rawKm >= 50
        ? 50
        : rawKm >= 25
          ? 25
          : rawKm >= 10
            ? 10
            : rawKm >= 5
              ? 5
              : 2;
  const barPx = niceKm / kmPerPx;
  const scaleMarkup = `
    <g transform="translate(16, ${h - 16})">
      <line x1="0" y1="0" x2="${barPx.toFixed(1)}" y2="0" stroke="var(--ink-soft)" stroke-width="2" />
      <line x1="0" y1="-3" x2="0" y2="3" stroke="var(--ink-soft)" stroke-width="1.5" />
      <line x1="${barPx.toFixed(1)}" y1="-3" x2="${barPx.toFixed(1)}" y2="3" stroke="var(--ink-soft)" stroke-width="1.5" />
      <text x="${(barPx + 6).toFixed(1)}" y="3" fill="var(--ink-mute)" font-family="var(--mono)" font-size="9">${niceKm} km</text>
    </g>`;

  return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${escapeHtml(options.ariaLabel)}">
    ${zonePolys.join("")}
    <polyline points="${trackPts.join(" ")}" fill="none" stroke="var(--accent)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
    ${zoneLabels.join("")}
    ${xcMarkup}
    ${scaleMarkup}
  </svg>`;
}

export function initPlayground(): void {
  const sampleAirspace = parseOpenAir(SAMPLE_CORRIDOR_OPENAIR);

  // ---- Tabs ----
  const tabButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[role="tab"][data-pg-tab]'),
  );
  const tabPanels = Array.from(
    document.querySelectorAll<HTMLElement>('[role="tabpanel"][data-pg-panel]'),
  );

  // ---- Tab 1 elements ----
  const dropzone = document.getElementById("igc-dropzone");
  const fileInput = document.getElementById("igc-file-input") as HTMLInputElement | null;
  const loadSampleBtn = document.getElementById("igc-load-sample");
  const dlXctskBtn = document.getElementById("igc-dl-xctsk") as HTMLButtonElement | null;
  const dlCupBtn = document.getElementById("igc-dl-cup") as HTMLButtonElement | null;
  const dlAirBtn = document.getElementById("igc-dl-air") as HTMLButtonElement | null;
  const igcStatus = document.getElementById("igc-status");
  const metaList = document.getElementById("igc-meta-list");
  const airspaceBadge = document.getElementById("igc-airspace-badge");
  const airspaceSummary = document.getElementById("igc-airspace-summary");
  const igcMetrics = document.getElementById("igc-metrics");
  const barogramEl = document.getElementById("igc-barogram");
  const trackMapEl = document.getElementById("igc-trackmap");
  const routeMetaEl = document.getElementById("igc-route-meta");
  const thermalsMetaEl = document.getElementById("igc-thermals-meta");
  const thermalsBody = document.getElementById("igc-thermals-body");

  // ---- Tab 2 (3D Replay) elements ----
  const replayFlightLabel = document.getElementById("replay-flight-label");
  const replayCanvas = document.getElementById("replay-canvas") as HTMLDivElement | null;
  const replayFallback = document.getElementById("replay-fallback");
  const replayFallbackReason = document.getElementById("replay-fallback-reason");
  const replayBackBtn = document.getElementById("replay-back-to-igc");
  const replayPlayBtn = document.getElementById("replay-play-btn") as HTMLButtonElement | null;
  const replayScrubber = document.getElementById("replay-scrubber") as HTMLInputElement | null;
  const replayTimeOut = document.getElementById("replay-time-out");
  const replayHudAlt = document.getElementById("replay-hud-alt");
  const replayHudVario = document.getElementById("replay-hud-vario");
  const replayHudSpeed = document.getElementById("replay-hud-speed");
  const replayHoverAirspace = document.getElementById("replay-hover-airspace");
  const replayAirspaceBtn = document.getElementById(
    "replay-airspace-toggle",
  ) as HTMLButtonElement | null;
  const replayFitBtn = document.getElementById("replay-fit-btn") as HTMLButtonElement | null;
  const cameraBtns = Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-replay-camera]"),
  );
  const styleBtns = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-replay-style]"));
  const speedBtns = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-replay-speed]"));

  // ---- Shared state ----
  let activeTab = "igc";
  let activeFlight: ActiveFlightState | null = null;
  let replayScene: FlightReplayScene | null = null;
  let replayLoading = false;
  let replayDirty = false;
  let activeReplay: Replay | null = null;
  let activeClock: ReplayClock | null = null;
  let clockUnsub: (() => void) | null = null;
  let activeCameraMode: ReplayCameraMode = "free";
  let activeStyleId: OpenReplayMapStyleId = "satellite";
  let activeSpeed = 10;
  let showAirspace = true;
  let cameraResetToken = 0;
  let fitBoundsToken = 0;

  const showReplayFallback = (visible: boolean, reason?: string) => {
    if (replayFallback) replayFallback.hidden = !visible;
    if (reason && replayFallbackReason) replayFallbackReason.textContent = reason;
  };

  const updateReplayHud = (tMs: number, playing: boolean) => {
    if (replayPlayBtn) {
      replayPlayBtn.textContent = playing ? "Pause" : "Play";
    }
    if (!activeReplay || !activeFlight) return;
    const spanMs = Math.max(1, activeReplay.endMs - activeReplay.startMs);
    const frac = Math.max(0, Math.min(1, (tMs - activeReplay.startMs) / spanMs));
    if (replayScrubber) {
      replayScrubber.value = String(Math.round(frac * 1000));
    }
    if (replayTimeOut) {
      const elapsedSec = Math.max(0, (tMs - activeReplay.startMs) / 1000);
      const totalSec = spanMs / 1000;
      replayTimeOut.textContent = `${formatCompactFlightDuration(elapsedSec)} / ${formatCompactFlightDuration(totalSec)}`;
    }
    const frame = activeReplay.frameAt(activeFlight.parsed.summary.id, tMs);
    if (replayHudAlt) replayHudAlt.textContent = formatAltitude(frame.altitudeM);
    if (replayHudVario) replayHudVario.textContent = formatVario(frame.varioMs);
    if (replayHudSpeed) replayHudSpeed.textContent = formatSpeed(frame.speedKmh);
  };

  const handleHoverAirspace = (info: AirspaceHoverInfo | null) => {
    if (!replayHoverAirspace) return;
    if (!info) {
      replayHoverAirspace.hidden = true;
      replayHoverAirspace.textContent = "";
      return;
    }
    replayHoverAirspace.hidden = false;
    replayHoverAirspace.textContent = `${info.name} · Class ${info.zoneClass} · ${info.band}`;
  };

  const buildReplayState = (flight: ActiveFlightState): ReplaySceneState => {
    const id = flight.parsed.summary.id;
    return {
      activeBounds: activeReplay?.bounds() ?? flight.parsed.summary.bounds,
      activeFlightId: id,
      analyses: new Map([[id, flight.analysis]]),
      cameraMode: activeCameraMode,
      cameraResetToken,
      clock: activeClock,
      colorFor: () => "#0f7490",
      fitBoundsToken,
      followId: id,
      onFollowPilot: () => {},
      onSeek: (tMs: number) => {
        activeClock?.seek(tMs);
      },
      replay: activeReplay,
      trackColorMode: "performance",
      overlays: {
        curtain: true,
        thermals: true,
        airspace: showAirspace,
        airspaceCeiling: false,
        sites: false,
        tethers: false,
        xcRoute: Boolean(flight.bestRoute),
        ghosts: false,
        relief: 1,
      },
      xcRoute: flight.bestRoute,
      airspaceCollection: sampleAirspace,
      airspaceDayMode: flight.dayMode,
      onHoverAirspace: handleHoverAirspace,
    };
  };

  const resetClockForFlight = (flight: ActiveFlightState) => {
    clockUnsub?.();
    clockUnsub = null;
    activeClock?.dispose();

    const replay = createReplay([{ summary: flight.parsed.summary, file: flight.parsed.track }]);
    const clock = createReplayClock({
      startMs: replay.startMs,
      endMs: replay.endMs,
    });
    clock.setSpeed(activeSpeed);
    const initialMs = replay.startMs + Math.round((replay.endMs - replay.startMs) * 0.14);
    clock.seek(initialMs);

    activeReplay = replay;
    activeClock = clock;
    clockUnsub = clock.subscribe((tMs, playing) => {
      updateReplayHud(tMs, playing);
    });
    updateReplayHud(clock.timeMs, clock.playing);

    if (replayFlightLabel) {
      const pilot = flight.parsed.metadata.pilot ?? "Pilot";
      replayFlightLabel.textContent = `3D replay — ${pilot} (${flight.label})`;
    }
  };

  const syncReplayScene = () => {
    if (!replayScene || !activeFlight || !activeReplay || !activeClock) return;
    replayScene.sync(buildReplayState(activeFlight));
  };

  const ensureReplayMounted = async () => {
    if (!activeFlight || !replayCanvas) return;

    if (!hasWebGl2()) {
      resetClockForFlight(activeFlight);
      showReplayFallback(
        true,
        "WebGL2 is unavailable in this browser session. Use the IGC & airspace tab for 2D charts and compliance checks.",
      );
      return;
    }

    if (replayScene) {
      if (replayDirty) {
        replayDirty = false;
        resetClockForFlight(activeFlight);
        fitBoundsToken += 1;
        syncReplayScene();
      }
      requestAnimationFrame(() => replayScene?.resize());
      return;
    }

    if (replayLoading) return;
    replayLoading = true;

    try {
      showReplayFallback(false);
      resetClockForFlight(activeFlight);
      const { FlightReplayScene: SceneCtor, createOpenStyleProvider } =
        await import("@azohra/xc.replay/scene");
      if (!activeFlight || !activeReplay || !activeClock) return;

      replayDirty = false;
      replayScene = new SceneCtor({
        container: replayCanvas,
        initialBounds: activeReplay.bounds(),
        styleId: activeStyleId,
        theme: currentTheme(),
        styleProvider: createOpenStyleProvider(),
        initialReplay: buildReplayState(activeFlight),
        onStyleFailedChange: (failed) => {
          showReplayFallback(
            failed,
            "Map tiles or WebGL2 failed to load. Check network access or return to the 2D IGC & airspace view.",
          );
        },
      });
      requestAnimationFrame(() => replayScene?.resize());
    } catch (err) {
      showReplayFallback(
        true,
        err instanceof Error ? err.message : "Unable to start the 3D replay scene.",
      );
    } finally {
      replayLoading = false;
    }
  };

  const activateTab = (name: string) => {
    activeTab = name;
    for (const btn of tabButtons) {
      btn.setAttribute("aria-selected", btn.dataset.pgTab === name ? "true" : "false");
    }
    for (const panel of tabPanels) {
      panel.hidden = panel.dataset.pgPanel !== name;
    }
    if (name === "replay") {
      void ensureReplayMounted();
    } else {
      activeClock?.pause();
    }
  };

  for (const btn of tabButtons) {
    btn.addEventListener("click", () => {
      if (btn.dataset.pgTab) activateTab(btn.dataset.pgTab);
    });
  }

  replayBackBtn?.addEventListener("click", () => activateTab("igc"));

  // ---- Replay controls ----
  replayPlayBtn?.addEventListener("click", () => {
    activeClock?.toggle();
  });

  replayScrubber?.addEventListener("input", () => {
    if (!activeReplay || !activeClock) return;
    const frac = Number(replayScrubber.value) / 1000;
    const tMs = activeReplay.startMs + frac * (activeReplay.endMs - activeReplay.startMs);
    activeClock.seek(tMs);
  });

  for (const btn of speedBtns) {
    btn.addEventListener("click", () => {
      const next = Number(btn.dataset.replaySpeed);
      if (!Number.isFinite(next) || next <= 0) return;
      activeSpeed = next;
      for (const b of speedBtns) {
        b.setAttribute("aria-pressed", b === btn ? "true" : "false");
      }
      activeClock?.setSpeed(next);
    });
  }

  for (const btn of cameraBtns) {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.replayCamera as ReplayCameraMode | undefined;
      if (!mode) return;
      activeCameraMode = mode;
      cameraResetToken += 1;
      for (const b of cameraBtns) {
        b.setAttribute("aria-pressed", b === btn ? "true" : "false");
      }
      syncReplayScene();
    });
  }

  for (const btn of styleBtns) {
    btn.addEventListener("click", () => {
      const styleId = btn.dataset.replayStyle as OpenReplayMapStyleId | undefined;
      if (!styleId) return;
      activeStyleId = styleId;
      for (const b of styleBtns) {
        b.setAttribute("aria-pressed", b === btn ? "true" : "false");
      }
      replayScene?.setStyle(styleId);
    });
  }

  replayAirspaceBtn?.addEventListener("click", () => {
    showAirspace = !showAirspace;
    replayAirspaceBtn.setAttribute("aria-pressed", showAirspace ? "true" : "false");
    if (!showAirspace) handleHoverAirspace(null);
    syncReplayScene();
  });

  replayFitBtn?.addEventListener("click", () => {
    replayScene?.fitCurrentView();
  });

  window.addEventListener("xc-theme-change", () => {
    replayScene?.setTheme(currentTheme());
  });

  window.addEventListener("pagehide", () => {
    clockUnsub?.();
    activeClock?.dispose();
    replayScene?.dispose();
    replayScene = null;
  });

  // ---- Tab 1: IGC & Airspace Inspector ----
  let flightSeq = 0;

  const analyzeIgcText = (igcText: string, label: string) => {
    try {
      const t0 = performance.now();
      flightSeq += 1;
      const flightId = `flight-${flightSeq}`;
      const parsed = parseIgcToTrackFile(igcText, flightId);
      const analysis = analyzeFlight(parsed.track);
      const stats = computeGlideStats(analysis, parsed.track);
      const runs = performanceRuns(analysis, parsed.track.seconds.length);
      const bestRoute = extractXcRouteOverlay(flightId, igcText);
      const compliance = auditTrackCompliance(parsed.track, sampleAirspace, {
        hasGRecord: parsed.metadata.hasGRecord,
        gRecordLineCount: parsed.metadata.gRecordLineCount,
        xcOverlay: bestRoute,
      });
      const elapsedMs = Math.round(performance.now() - t0);

      const task = buildInstrumentTask(label, parsed.track, analysis, bestRoute);
      activeFlight = {
        label,
        parsed,
        analysis,
        bestRoute,
        dayMode: compliance.dayMode,
        task,
      };

      if (replayScene) {
        if (activeTab === "replay") {
          resetClockForFlight(activeFlight);
          fitBoundsToken += 1;
          syncReplayScene();
        } else {
          activeClock?.pause();
          replayDirty = true;
        }
      } else if (replayFlightLabel) {
        const pilot = parsed.metadata.pilot ?? "Pilot";
        replayFlightLabel.textContent = `3D replay — ${pilot} (${label})`;
      }

      if (igcStatus) {
        igcStatus.className = "pg-status pg-status--spaced";
        igcStatus.textContent = `Parsed ${parsed.metadata.fixCount.toLocaleString("en-CA")} fixes in ${elapsedMs} ms (${label}).`;
      }

      if (metaList) {
        const items: Array<[string, string]> = [
          ["Pilot", parsed.metadata.pilot ?? "Unlogged"],
          ["Wing", parsed.metadata.glider ?? "Unlogged"],
          ["Date", parsed.metadata.date ?? "—"],
          ["Duration", formatCompactFlightDuration(parsed.summary.durationSeconds ?? 0)],
          ["Baro channel", parsed.metadata.hasBaroAltitude ? "Usable" : "GPS only"],
          ["G-Record", parsed.metadata.hasGRecord ? "Present" : "Unsigned"],
        ];
        metaList.innerHTML = items
          .map(([dt, dd]) => `<div><dt>${escapeHtml(dt)}</dt><dd>${escapeHtml(dd)}</dd></div>`)
          .join("");
      }

      const hardCount =
        compliance.airspace.hardIncursions.length +
        compliance.airspace.transponderEIncursions.length;
      if (airspaceBadge) {
        if (hardCount > 0 || !compliance.airspace.classBCompliant) {
          airspaceBadge.className = "pg-badge pg-badge--bad";
          airspaceBadge.textContent = `${hardCount} incursion${hardCount === 1 ? "" : "s"}`;
        } else {
          airspaceBadge.className = "pg-badge pg-badge--good";
          airspaceBadge.textContent = `Clear · ${compliance.airspace.activeZones} zones`;
        }
      }

      if (airspaceSummary) {
        airspaceSummary.innerHTML = compliance.checks
          .map((c) => {
            const cls =
              c.status === "pass"
                ? "pg-badge--good"
                : c.status === "fail"
                  ? "pg-badge--bad"
                  : c.status === "info"
                    ? "pg-badge--info"
                    : "pg-badge--warn";
            return `<div class="pg-compliance-row">
              <div class="pg-compliance-row__text">
                <span class="pg-compliance-row__title">${escapeHtml(c.label)}</span>
                <span class="pg-compliance-row__summary">${escapeHtml(c.summary)}</span>
              </div>
              <span class="pg-badge ${cls}">${escapeHtml(c.status.toUpperCase())}</span>
            </div>`;
          })
          .join("");
      }

      const fixN = parsed.track.latitudes.length;
      const openDistanceKm =
        fixN >= 2
          ? haversineKm(
              parsed.track.latitudes[0] ?? 0,
              parsed.track.longitudes[0] ?? 0,
              parsed.track.latitudes[fixN - 1] ?? 0,
              parsed.track.longitudes[fixN - 1] ?? 0,
            )
          : 0;

      if (igcMetrics) {
        igcMetrics.innerHTML = [
          metricCard(
            "XC score",
            bestRoute ? formatKm(bestRoute.distanceKm) : formatKm(openDistanceKm),
            bestRoute
              ? `${bestRoute.routeType} · ${bestRoute.points.toFixed(1)} pts`
              : "Open straight distance",
          ),
          metricCard(
            "Thermals",
            `${stats.thermalCount} climbs`,
            stats.thermalCount > 0
              ? `Avg ${formatVario(stats.meanClimbMs)} · Best ${formatVario(stats.bestClimbMs)}`
              : "No sustained thermals",
          ),
          metricCard(
            "Glides",
            stats.meanGlideRatio !== null ? `${stats.meanGlideRatio.toFixed(1)}:1` : "—",
            `Best ${stats.bestGlideRatio !== null ? `${stats.bestGlideRatio.toFixed(1)}:1` : "—"} · ${formatKm(stats.totalGlideKm)}`,
          ),
          metricCard(
            "Max altitude",
            formatAltitude(parsed.summary.maxAltitudeM ?? 0),
            `Track ${formatKm(parsed.summary.trackKm ?? 0)} · ${Math.round(stats.circlingFraction * 100)}% thermal`,
          ),
        ].join("");
      }

      if (barogramEl) {
        const shelfM = trackOverlapsSampleCorridor(parsed.track) ? SAMPLE_SHELF_FLOOR_M : null;
        barogramEl.innerHTML = renderIgcBarogramSvg(parsed.track, runs, shelfM);
      }

      if (routeMetaEl) {
        routeMetaEl.textContent = bestRoute
          ? `${bestRoute.routeType}: ${bestRoute.distanceKm.toFixed(1)} km (${bestRoute.points.toFixed(1)} pts)`
          : `Open distance: ${openDistanceKm.toFixed(1)} km`;
      }

      if (trackMapEl) {
        const lonLat = parsed.track.longitudes.map(
          (lon, i) => [lon, parsed.track.latitudes[i] ?? 0] as const,
        );
        trackMapEl.innerHTML = render2dMapSvg({
          pathLonLat: lonLat,
          airspace: sampleAirspace,
          overlayRoute: bestRoute,
          ariaLabel: "2D ground track with airspace zones and scored XContest route legs",
        });
      }

      if (thermalsMetaEl) {
        thermalsMetaEl.textContent = `${analysis.climbs.length} detected · +${Math.round(stats.totalClimbM)} m total gain`;
      }

      if (thermalsBody) {
        if (analysis.climbs.length === 0) {
          thermalsBody.innerHTML = `<tr><td colspan="6" style="color:var(--ink-mute);">No sustained thermals detected (&ge; 50 m gain).</td></tr>`;
        } else {
          thermalsBody.innerHTML = analysis.climbs
            .map((c, idx) => {
              const wind = c.wind
                ? `${Math.round(c.wind.fromDeg)}° @ ${formatSpeed(c.wind.speedKmh)}`
                : "—";
              return `<tr>
                <td class="pg-mono">${idx + 1}</td>
                <td class="pg-mono">${formatAltitude(c.baseM)}</td>
                <td class="pg-mono">${formatAltitude(c.topM)}</td>
                <td class="pg-mono">+${Math.round(c.gainM)} m</td>
                <td class="pg-mono">${formatVario(c.averageMs)}</td>
                <td class="pg-mono">${escapeHtml(wind)}</td>
              </tr>`;
            })
            .join("");
        }
      }

      if (dlXctskBtn) dlXctskBtn.disabled = false;
      if (dlCupBtn) dlCupBtn.disabled = false;
      if (dlAirBtn) dlAirBtn.disabled = false;
    } catch (err) {
      if (igcStatus) {
        igcStatus.className = "pg-status pg-status--spaced pg-status--error";
        igcStatus.textContent = err instanceof Error ? err.message : "Failed to parse IGC file.";
      }
    }
  };

  const loadFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        analyzeIgcText(reader.result, file.name);
      }
    };
    reader.readAsText(file);
  };

  fileInput?.addEventListener("change", () => {
    const f = fileInput.files?.[0];
    if (f) loadFile(f);
  });

  if (dropzone) {
    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("is-dragging");
    });
    dropzone.addEventListener("dragleave", () => {
      dropzone.classList.remove("is-dragging");
    });
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("is-dragging");
      const f = e.dataTransfer?.files?.[0];
      if (f) loadFile(f);
    });
  }

  loadSampleBtn?.addEventListener("click", () => {
    analyzeIgcText(buildSampleRidgePrairieIgc(), "sample-ridge-prairie.igc");
  });

  dlXctskBtn?.addEventListener("click", () => {
    if (!activeFlight) return;
    const slug = activeFlight.label.replace(/\.igc$/i, "");
    triggerDownload(`${slug}.xctsk`, generateXctsk(activeFlight.task), "application/json");
  });

  dlCupBtn?.addEventListener("click", () => {
    if (!activeFlight) return;
    const slug = activeFlight.label.replace(/\.igc$/i, "");
    triggerDownload(`${slug}.cup`, generateCup(activeFlight.task), "text/csv;charset=utf-8");
  });

  dlAirBtn?.addEventListener("click", () => {
    const dayMode = activeFlight?.dayMode ?? "weekend";
    const airText = generateFilteredOpenAir(sampleAirspace, {
      dayMode,
      maxFloorM: 3810,
      headerTitle: "xc by Azohra Playground Sample Corridor",
    });
    triggerDownload(`xc-corridor-${dayMode}.air`, airText, "text/plain;charset=utf-8");
  });

  // Load the sample flight immediately on boot
  analyzeIgcText(buildSampleRidgePrairieIgc(), "sample-ridge-prairie.igc");
}
