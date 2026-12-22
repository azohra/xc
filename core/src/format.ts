import type { FlightSummary } from "./types.js";

const METERS = new Intl.NumberFormat("en-CA", { maximumFractionDigits: 0 });

// Canonical human labels for igc-xc-score route names.
const ROUTE_TYPE_LABELS: Record<string, string> = {
  "Closed FAI Triangle": "Closed FAI",
  "Closed Free Triangle": "Closed flat",
  "FAI Triangle": "FAI triangle",
  "Free Flight": "Free flight",
  "Free Triangle": "Flat triangle",
  "Open Distance": "Open distance",
  "Out & Return": "Out & return",
};

export function flightName(
  flight: Pick<FlightSummary, "regionName" | "siteName" | "title">,
): string {
  return flight.title ?? flight.siteName ?? flight.regionName ?? "Unlogged site";
}

export function routeTypeLabel(routeType: string | null): string | null {
  if (!routeType) return null;
  return ROUTE_TYPE_LABELS[routeType] ?? routeType;
}

export function formatPoints(points: number): string {
  return `${points.toFixed(1)} pts`;
}

// Compact duration spelling clamped at zero (scrub positions can sit just before scoring).
export function formatCompactFlightDuration(seconds: number): string {
  const minutes = Math.max(0, Math.round(seconds / 60));
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return `${minutes}m`;
  const remainder = minutes % 60;
  return remainder === 0 ? `${hours}h` : `${hours}h ${remainder}m`;
}

export function formatKm(km: number): string {
  return `${km.toFixed(1)} km`;
}

// Short, unambiguous label: first name plus last initial (preserving full surname
// when the first name is already an initial like "J Leus").
export function shortPilotName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return parts[0] ?? "";
  if (parts[0].replace(/\.$/, "").length <= 1) return `${parts[0]} ${parts[parts.length - 1]}`;
  return `${parts[0]} ${parts[parts.length - 1][0]}.`;
}

export function formatAltitude(meters: number): string {
  return `${METERS.format(Math.round(meters))} m`;
}

export function formatVario(metersPerSecond: number): string {
  // + 0 normalizes -0 so weak sink never reads "-0.0".
  const rounded = Math.round(metersPerSecond * 10) / 10 + 0;
  const sign = rounded > 0 ? "+" : "";
  return `${sign}${rounded.toFixed(1)} m/s`;
}

export function formatSpeed(kmh: number): string {
  return `${Math.round(kmh)} km/h`;
}

export function formatDeltaKm(deltaKm: number): string {
  const rounded = Math.round(deltaKm * 10) / 10 + 0;
  const sign = rounded > 0 ? "+" : "";
  return `${sign}${rounded.toFixed(1)} km`;
}

export function formatDeltaAltM(deltaAltM: number): string {
  const rounded = Math.round(deltaAltM) + 0;
  const sign = rounded > 0 ? "+" : "";
  return `${sign}${rounded} m`;
}
