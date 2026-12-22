import {
  auditTrackCompliance,
  type AirspaceDayMode,
  type AirspaceZoneCollection,
} from "@azohra/xc.airspace";
import {
  analyzeFlight,
  computeGlideStats,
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
  type GlideStats,
  type InstrumentTask,
  type InstrumentTurnpoint,
  type XcRouteOverlay,
} from "@azohra/xc.core";
import { parseIgcToTrackFile, type ParsedIgcFlight } from "@azohra/xc.core/igc";
import { SAMPLE_SHELF_FLOOR_M } from "./sample-flight";

export const SAMPLE_FLIGHT_LABEL = "sample-ridge-prairie.igc";

export interface PlaygroundFlightModel {
  label: string;
  flightId: string;
  parsed: ParsedIgcFlight;
  analysis: FlightAnalysis;
  stats: GlideStats;
  runs: ReturnType<typeof performanceRuns>;
  bestRoute: XcRouteOverlay | null;
  routePending: boolean;
  openDistanceKm: number;
  compliance: ReturnType<typeof auditTrackCompliance>;
  dayMode: AirspaceDayMode;
  task: InstrumentTask;
  shelfFloorM: number | null;
}

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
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

export function buildInstrumentTask(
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

export function analyzePlaygroundFlight(options: {
  igcText: string;
  label: string;
  flightId: string;
  airspace: AirspaceZoneCollection;
  bestRoute?: XcRouteOverlay | null;
  routePending?: boolean;
}): PlaygroundFlightModel {
  const { igcText, label, flightId, airspace, bestRoute = null, routePending = false } = options;
  const parsed = parseIgcToTrackFile(igcText, flightId);
  const analysis = analyzeFlight(parsed.track);
  const stats = computeGlideStats(analysis, parsed.track);
  const runs = performanceRuns(analysis, parsed.track.seconds.length);
  const compliance = auditTrackCompliance(parsed.track, airspace, {
    hasGRecord: parsed.metadata.hasGRecord,
    gRecordLineCount: parsed.metadata.gRecordLineCount,
    xcOverlay: bestRoute,
  });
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
  const task = buildInstrumentTask(label, parsed.track, analysis, bestRoute);
  const shelfFloorM = trackOverlapsSampleCorridor(parsed.track) ? SAMPLE_SHELF_FLOOR_M : null;

  return {
    label,
    flightId,
    parsed,
    analysis,
    stats,
    runs,
    bestRoute,
    routePending,
    openDistanceKm,
    compliance,
    dayMode: compliance.dayMode,
    task,
    shelfFloorM,
  };
}

export function applyScoredRoute(
  model: PlaygroundFlightModel,
  airspace: AirspaceZoneCollection,
  bestRoute: XcRouteOverlay | null,
): PlaygroundFlightModel {
  const compliance = auditTrackCompliance(model.parsed.track, airspace, {
    hasGRecord: model.parsed.metadata.hasGRecord,
    gRecordLineCount: model.parsed.metadata.gRecordLineCount,
    xcOverlay: bestRoute,
  });
  const task = buildInstrumentTask(model.label, model.parsed.track, model.analysis, bestRoute);
  return {
    ...model,
    bestRoute,
    routePending: false,
    compliance,
    dayMode: compliance.dayMode,
    task,
  };
}

function metricCard(label: string, value: string, sub: string): string {
  return `<div class="pg-metric">
    <div class="pg-metric__label">${escapeHtml(label)}</div>
    <div class="pg-metric__value">${escapeHtml(value)}</div>
    <div class="pg-metric__sub">${escapeHtml(sub)}</div>
  </div>`;
}

export function renderMetricsHtml(model: PlaygroundFlightModel): string {
  const { parsed, stats, bestRoute, routePending, openDistanceKm } = model;
  const xcSub = routePending
    ? "Scoring XContest route..."
    : bestRoute
      ? `${bestRoute.routeType} · ${bestRoute.points.toFixed(1)} pts`
      : "Open straight distance";

  return [
    metricCard(
      "XC score",
      bestRoute ? formatKm(bestRoute.distanceKm) : formatKm(openDistanceKm),
      xcSub,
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

export function renderMetaHtml(model: PlaygroundFlightModel): string {
  const { parsed } = model;
  const items: Array<[string, string]> = [
    ["Pilot", parsed.metadata.pilot ?? "Unlogged"],
    ["Wing", parsed.metadata.glider ?? "Unlogged"],
    ["Date", parsed.metadata.date ?? "—"],
    ["Duration", formatCompactFlightDuration(parsed.summary.durationSeconds ?? 0)],
    ["Baro channel", parsed.metadata.hasBaroAltitude ? "Usable" : "GPS only"],
    ["G-Record", parsed.metadata.hasGRecord ? "Present" : "Unsigned"],
  ];
  return items
    .map(([dt, dd]) => `<div><dt>${escapeHtml(dt)}</dt><dd>${escapeHtml(dd)}</dd></div>`)
    .join("");
}

export function airspaceBadgeState(model: PlaygroundFlightModel): {
  className: string;
  text: string;
} {
  const { compliance } = model;
  const hardCount =
    compliance.airspace.hardIncursions.length + compliance.airspace.transponderEIncursions.length;
  if (hardCount > 0 || !compliance.airspace.classBCompliant) {
    return {
      className: "pg-badge pg-badge--bad",
      text: `${hardCount} incursion${hardCount === 1 ? "" : "s"}`,
    };
  }
  return {
    className: "pg-badge pg-badge--good",
    text: `Clear · ${compliance.airspace.activeZones} zones`,
  };
}

export function renderAirspaceSummaryHtml(model: PlaygroundFlightModel): string {
  return model.compliance.checks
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

export function renderThermalsRowsHtml(model: PlaygroundFlightModel): string {
  if (model.analysis.climbs.length === 0) {
    return `<tr><td colspan="6" class="pg-table__empty">No sustained thermals detected (&ge; 50 m gain).</td></tr>`;
  }
  return model.analysis.climbs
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

export function formatRouteMeta(model: PlaygroundFlightModel): string {
  if (model.routePending) {
    return `Open distance: ${model.openDistanceKm.toFixed(1)} km · Scoring XContest route...`;
  }
  if (model.bestRoute) {
    return `${model.bestRoute.routeType}: ${model.bestRoute.distanceKm.toFixed(1)} km (${model.bestRoute.points.toFixed(1)} pts)`;
  }
  return `Open distance: ${model.openDistanceKm.toFixed(1)} km`;
}

export function formatThermalsMeta(model: PlaygroundFlightModel): string {
  return `${model.analysis.climbs.length} detected · +${Math.round(model.stats.totalClimbM)} m total gain`;
}

export function formatStatusText(model: PlaygroundFlightModel, elapsedMs?: number): string {
  const fixes = model.parsed.metadata.fixCount.toLocaleString("en-CA");
  if (elapsedMs !== undefined) {
    const suffix = model.routePending ? " · scoring route..." : "";
    return `${model.label} · ${fixes} fixes · parsed in ${elapsedMs} ms${suffix}`;
  }
  return `${model.label} · ${fixes} fixes · loaded locally`;
}

export function formatReplayFlightLabel(model: PlaygroundFlightModel): string {
  const pilot = model.parsed.metadata.pilot ?? "Pilot";
  return `3D replay — ${pilot} (${model.label})`;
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

export function renderBarogramSvg(model: PlaygroundFlightModel): string {
  const {
    parsed: { track },
    runs,
    shelfFloorM,
  } = model;
  const w = 640;
  const h = 225;
  const padL = 52;
  const padR = 16;
  const padT = 20;
  const padB = 30;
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
      `<text x="${padL - 7}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end" fill="var(--ink-mute)" font-family="var(--mono)" font-size="10.5">${a}m</text>`,
    );
  }

  const tickCount = 5;
  for (let k = 0; k <= tickCount; k++) {
    const sec = t0 + ((t1 - t0) * k) / tickCount;
    const x = xOf(sec).toFixed(1);
    const label = formatCompactFlightDuration(sec - t0);
    const anchor = k === 0 ? "start" : k === tickCount ? "end" : "middle";
    gridParts.push(
      `<text x="${x}" y="${h - 8}" text-anchor="${anchor}" fill="var(--ink-mute)" font-family="var(--mono)" font-size="10.5">+${label}</text>`,
    );
  }

  const peakX = xOf(track.seconds[peakIdx] ?? t0);
  const peakY = yOf(maxAlt);

  let shelfMarkup = "";
  let shelfY: number | null = null;
  if (shelfFloorM !== null && shelfFloorM > yMin && shelfFloorM < yMax) {
    shelfY = yOf(shelfFloorM);
    const shelfOnLeft = peakX > w * 0.58 && Math.abs(peakY - shelfY) < 28;
    const labelX = shelfOnLeft ? padL + 8 : w - padR - 6;
    const labelAnchor = shelfOnLeft ? "start" : "end";
    const shelfText = `CLASS C SHELF ${shelfFloorM} m`;
    const pillW = shelfText.length * 6.2 + 12;
    const pillX = labelAnchor === "start" ? labelX - 5 : labelX - pillW + 5;
    const pillY = Math.max(padT + 2, shelfY - 17);
    shelfMarkup = `
      <rect x="${padL}" y="${padT}" width="${plotW}" height="${Math.max(0, shelfY - padT).toFixed(1)}" fill="color-mix(in srgb, var(--airspace-danger) 10%, transparent)" />
      <line x1="${padL}" y1="${shelfY.toFixed(1)}" x2="${w - padR}" y2="${shelfY.toFixed(1)}" stroke="var(--airspace-danger)" stroke-width="1.2" stroke-dasharray="5 3" />
      <rect x="${pillX.toFixed(1)}" y="${pillY.toFixed(1)}" width="${pillW.toFixed(1)}" height="15" rx="3" fill="var(--surface)" fill-opacity="0.92" />
      <text x="${labelX}" y="${(pillY + 11).toFixed(1)}" text-anchor="${labelAnchor}" fill="var(--airspace-danger)" font-family="var(--mono)" font-size="10" font-weight="600">${shelfText}</text>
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
  const peakOffset = peakAnchor === "end" ? -10 : 10;
  const nearShelf = shelfY !== null && Math.abs(peakY - shelfY) < 20;
  const peakTextY = nearShelf
    ? Math.min(padT + plotH - 8, peakY + 14)
    : Math.max(padT + 12, peakY - 7);
  const peakLabel = `MAX ${Math.round(maxAlt)} m`;
  const peakLabelX = peakX + peakOffset;
  const peakPillW = peakLabel.length * 6.5 + 10;
  const peakPillX = peakAnchor === "start" ? peakLabelX - 5 : peakLabelX - peakPillW + 5;

  return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Flight altitude barogram coloured by climb and glide performance">
    ${gridParts.join("")}
    ${shelfMarkup}
    <path d="${areaPath}" fill="color-mix(in srgb, var(--accent) 10%, transparent)" />
    ${runPaths.join("")}
    <circle cx="${peakX.toFixed(1)}" cy="${peakY.toFixed(1)}" r="3.6" fill="var(--surface)" stroke="var(--accent)" stroke-width="2" />
    <rect x="${peakPillX.toFixed(1)}" y="${(peakTextY - 11.5).toFixed(1)}" width="${peakPillW.toFixed(1)}" height="15" rx="3" fill="var(--surface)" fill-opacity="0.92" />
    <text x="${peakLabelX.toFixed(1)}" y="${peakTextY.toFixed(1)}" text-anchor="${peakAnchor}" fill="var(--ink)" font-family="var(--mono)" font-size="10.5" font-weight="600">${peakLabel}</text>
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

export function render2dMapSvg(
  model: PlaygroundFlightModel,
  airspace: AirspaceZoneCollection | null,
): string {
  const {
    parsed: { track },
    bestRoute,
  } = model;
  const pathLonLat = track.longitudes.map((lon, i) => [lon, track.latitudes[i] ?? 0] as const);
  const ariaLabel = "2D ground track with airspace zones and scored XContest route legs";
  const w = 640;
  const h = 280;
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

  for (const [lon, lat] of pathLonLat) include(lon, lat);

  if (!Number.isFinite(minLon)) {
    return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${escapeHtml(ariaLabel)}"></svg>`;
  }

  const rings = airspace ? extractExteriorRings(airspace) : [];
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
  const placedBoxes: LabelBox[] = [{ x0: 10, y0: h - 32, x1: 175, y1: h }];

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
      ? "color-mix(in srgb, var(--airspace-danger) 12%, transparent)"
      : "color-mix(in srgb, var(--airspace-caution) 9%, transparent)";
    zonePolys.push(
      `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="1.2" />`,
    );

    const cx = z.ring.reduce((s, p) => s + (p[0] ?? 0), 0) / Math.max(1, z.ring.length);
    const cy = z.ring.reduce((s, p) => s + (p[1] ?? 0), 0) / Math.max(1, z.ring.length);
    const bandLabel = z.floorM <= 0 ? `GND–${z.ceilingM}m` : `${z.floorM}–${z.ceilingM}m`;
    const text = `${z.name} (${bandLabel})`;
    const estW = text.length * 5.8 + 12;
    const estHalfW = estW * 0.5;
    const baseLx = Math.max(estHalfW + 8, Math.min(w - estHalfW - 8, xOf(cx)));
    const baseLy = Math.max(18, Math.min(h - 14, yOf(cy)));
    const yCandidates = [baseLy, baseLy - 18, baseLy + 18, baseLy - 34, baseLy + 34];
    for (const ly of yCandidates) {
      if (ly < 16 || ly > h - 12) continue;
      const box: LabelBox = {
        x0: baseLx - estHalfW,
        y0: ly - 11,
        x1: baseLx + estHalfW,
        y1: ly + 5,
      };
      if (!placedBoxes.some((b) => boxesOverlap(b, box))) {
        placedBoxes.push(box);
        zoneLabels.push(
          `<rect x="${(baseLx - estHalfW).toFixed(1)}" y="${(ly - 11).toFixed(1)}" width="${estW.toFixed(1)}" height="16" rx="3" fill="var(--surface)" fill-opacity="0.94" />`,
          `<text x="${baseLx.toFixed(1)}" y="${(ly + 1).toFixed(1)}" text-anchor="middle" fill="${stroke}" font-family="var(--mono)" font-size="9.5" font-weight="600">${escapeHtml(text)}</text>`,
        );
        break;
      }
    }
  }

  const stride = Math.max(1, Math.floor(pathLonLat.length / 500));
  const trackPts: string[] = [];
  for (let i = 0; i < pathLonLat.length; i += stride) {
    const pt = pathLonLat[i];
    if (pt) trackPts.push(`${xOf(pt[0]).toFixed(1)},${yOf(pt[1]).toFixed(1)}`);
  }
  const lastPt = pathLonLat[pathLonLat.length - 1];
  if (lastPt) trackPts.push(`${xOf(lastPt[0]).toFixed(1)},${yOf(lastPt[1]).toFixed(1)}`);

  let xcMarkup = "";
  if (bestRoute && bestRoute.legs.length > 0) {
    const legLines = bestRoute.legs
      .map(
        (leg) =>
          `<line x1="${xOf(leg.from[0]).toFixed(1)}" y1="${yOf(leg.from[1]).toFixed(1)}" x2="${xOf(leg.to[0]).toFixed(1)}" y2="${yOf(leg.to[1]).toFixed(1)}" stroke="var(--track-climb)" stroke-width="2.1" stroke-dasharray="6 3" />`,
      )
      .join("");

    const tpDots = bestRoute.turnpoints
      .map((tp) => {
        const x = xOf(tp.lngLat[0]);
        const y = yOf(tp.lngLat[1]);
        const textW = tp.label.length * 6.4 + 10;
        const candidates: Array<{ dx: number; dy: number; anchor: "start" | "end" }> = [
          { dx: 8, dy: -8, anchor: "start" },
          { dx: 8, dy: 16, anchor: "start" },
          { dx: -8, dy: -8, anchor: "end" },
          { dx: -8, dy: 16, anchor: "end" },
          { dx: 8, dy: -22, anchor: "start" },
          { dx: 8, dy: 26, anchor: "start" },
        ];
        let chosen = candidates[0]!;
        let chosenBox: LabelBox | null = null;
        for (const cand of candidates) {
          const lx = x + cand.dx;
          const ly = y + cand.dy;
          const box: LabelBox =
            cand.anchor === "start"
              ? { x0: lx - 3, y0: ly - 11, x1: lx + textW - 3, y1: ly + 4 }
              : { x0: lx - textW + 3, y0: ly - 11, x1: lx + 3, y1: ly + 4 };
          const inBounds = box.x0 >= 6 && box.x1 <= w - 6 && box.y0 >= 6 && box.y1 <= h - 6;
          if (inBounds && !placedBoxes.some((b) => boxesOverlap(b, box))) {
            chosen = cand;
            chosenBox = box;
            break;
          }
        }
        const labelX = x + chosen.dx;
        const labelY = y + chosen.dy;
        const pillX = chosen.anchor === "start" ? labelX - 4 : labelX - textW + 4;
        if (chosenBox) placedBoxes.push(chosenBox);
        return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4.5" fill="var(--surface)" stroke="var(--track-climb)" stroke-width="2" />
          <rect x="${pillX.toFixed(1)}" y="${(labelY - 11).toFixed(1)}" width="${textW.toFixed(1)}" height="15" rx="3" fill="var(--surface)" fill-opacity="0.92" />
          <text x="${labelX.toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="${chosen.anchor}" fill="var(--ink)" font-family="var(--mono)" font-size="10" font-weight="650">${escapeHtml(tp.label)}</text>`;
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
      <text x="${(barPx + 6).toFixed(1)}" y="3.5" fill="var(--ink-mute)" font-family="var(--mono)" font-size="10">${niceKm} km</text>
    </g>`;

  return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${escapeHtml(ariaLabel)}">
    ${zonePolys.join("")}
    <polyline points="${trackPts.join(" ")}" fill="none" stroke="var(--accent)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
    ${zoneLabels.join("")}
    ${xcMarkup}
    ${scaleMarkup}
  </svg>`;
}
