import { z } from "zod";
import type { FlightSummary } from "./types.js";

const flightBookScopes = ["all", "mine"] as const;
export type FlightBookScope = (typeof flightBookScopes)[number];

const flightBookSorts = ["date", "pilot", "site", "points", "xc", "airtime", "top"] as const;
export type FlightBookSort = (typeof flightBookSorts)[number];

const flightBookDirections = ["asc", "desc"] as const;
export type FlightBookDirection = (typeof flightBookDirections)[number];

export const FLIGHT_BOOK_PAGE_SIZE = 25;
export const FLIGHT_BOOK_DAYS_PER_PAGE = 10;

const QUERY_MAX = 80;
const SITE_MAX = 120;

// Years run by flightDate; "all" lifts the filter. Omitting year defaults to
// the latest season that has flights so off-season visits never land blank.
export const ALL_FLIGHT_YEARS = "all";
const FLIGHT_YEAR = /^\d{4}$/;

export const flightBookInput = z.object({
  scope: z.enum(flightBookScopes),
  query: z.string().trim().max(QUERY_MAX),
  site: z.string().trim().max(SITE_MAX),
  year: z.union([z.literal(ALL_FLIGHT_YEARS), z.string().regex(FLIGHT_YEAR)]).optional(),
  sort: z.enum(flightBookSorts),
  direction: z.enum(flightBookDirections),
  page: z.number().int().positive(),
});

export function flightBookQuery(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, QUERY_MAX) : "";
}

export function flightBookSite(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, SITE_MAX) : "";
}

export function explicitFlightBookYear(value: unknown): string | undefined {
  const year = typeof value === "number" ? String(value) : value;
  return year === ALL_FLIGHT_YEARS || (typeof year === "string" && FLIGHT_YEAR.test(year))
    ? year
    : undefined;
}

/**
 * Resolves the effective season filter:
 * - `"all"` stays `"all"`.
 * - When no year was explicitly requested, picks the latest season with flights
 *   (preferring the viewer's own latest season when `scope === "mine"`).
 * - When `currentYear` was passed as a default during the off-season (0 logged
 *   flights in `currentYear` while earlier seasons exist), automatically falls
 *   back to the latest season that has flights.
 */
export function resolveEffectiveFlightBookYear({
  clubYears,
  currentYear,
  requestedYear,
  scopeYears,
}: {
  clubYears: readonly string[];
  currentYear: string;
  requestedYear: string | undefined;
  scopeYears: readonly string[];
}): string {
  if (requestedYear === ALL_FLIGHT_YEARS) return ALL_FLIGHT_YEARS;
  const latestAvailable = scopeYears[0] ?? clubYears[0];
  if (!requestedYear) return latestAvailable ?? currentYear;
  if (
    requestedYear === currentYear &&
    !clubYears.includes(currentYear) &&
    latestAvailable !== undefined
  ) {
    return latestAvailable;
  }
  return requestedYear;
}

// URL carries a direction only when it differs from the sort's default;
// callers resolve the effective one with flightBookDirection.
export function explicitFlightBookDirection(value: unknown): FlightBookDirection | undefined {
  return flightBookDirections.includes(value as FlightBookDirection)
    ? (value as FlightBookDirection)
    : undefined;
}

export type FlightBookInput = z.infer<typeof flightBookInput>;

export type FlightBookStats = {
  totalFlights: number;
  totalXcKm: number;
  totalDurationSeconds: number;
  bestXcKm: number;
  maxAltitudeM: number;
};

export type FlightBookResult<T extends FlightSummary = FlightSummary> = {
  flights: T[];
  page: number;
  pageCount: number;
  sites: string[];
  // Every year with a flight the viewer can see, newest first.
  years: string[];
  // Every year with a flight in the active scope ("all" or "mine"), newest first.
  scopeYears: string[];
  // Resolved year filter after smart off-season defaulting ("all" or "YYYY").
  effectiveYear: string;
  total: number;
  stats: FlightBookStats;
};

export function flightBookScope(value: unknown): FlightBookScope {
  return flightBookScopes.includes(value as FlightBookScope) ? (value as FlightBookScope) : "all";
}

export function flightBookSort(value: unknown): FlightBookSort {
  return flightBookSorts.includes(value as FlightBookSort) ? (value as FlightBookSort) : "date";
}

export function flightBookDirection(
  value: unknown,
  fallback: FlightBookDirection = "desc",
): FlightBookDirection {
  return flightBookDirections.includes(value as FlightBookDirection)
    ? (value as FlightBookDirection)
    : fallback;
}

export function defaultFlightBookDirection(sort: FlightBookSort): FlightBookDirection {
  return sort === "pilot" || sort === "site" ? "asc" : "desc";
}

export function flightBookPage(value: unknown): number {
  const page = typeof value === "number" ? value : Number(value);
  return Number.isSafeInteger(page) && page > 0 ? page : 1;
}
