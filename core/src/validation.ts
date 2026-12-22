import { z } from "zod";
import { flightHighlightKinds, MAX_COMPARE_FLIGHTS } from "./types.js";

// Shared Zod v4 contracts for flight tracks, metadata, replay queries, and logbook forms.

export const rowIdSchema = z.string().trim().min(1).max(64);

export const loggedWindSchema = z
  .object({
    seconds: z.array(z.number().finite()),
    fromDeg: z.array(z.number().finite().min(0).max(360)),
    speedKmh: z.array(z.number().finite().min(0)),
  })
  .refine(
    (wind) =>
      wind.seconds.length === wind.fromDeg.length && wind.seconds.length === wind.speedKmh.length,
    "Logged wind arrays must have equal length",
  );

export const flightTrackFileSchema = z
  .object({
    version: z.union([z.literal(1), z.literal(2)]),
    id: rowIdSchema,
    startMs: z.number().finite(),
    seconds: z.array(z.number().finite()).min(1),
    longitudes: z.array(z.number().finite().min(-180).max(180)).min(1),
    latitudes: z.array(z.number().finite().min(-90).max(90)).min(1),
    altitudes: z.array(z.number().finite()).min(1),
    altitudesBaro: z.array(z.number().finite()).nullable(),
    wind: loggedWindSchema.nullable().optional(),
  })
  .superRefine((track, ctx) => {
    const count = track.seconds.length;
    if (
      track.longitudes.length !== count ||
      track.latitudes.length !== count ||
      track.altitudes.length !== count
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Track columnar arrays must have equal length",
      });
    }
    if (track.altitudesBaro !== null && track.altitudesBaro.length !== count) {
      ctx.addIssue({
        code: "custom",
        path: ["altitudesBaro"],
        message: "altitudesBaro length must match seconds length",
      });
    }
    for (let index = 1; index < count; index += 1) {
      if (track.seconds[index] <= track.seconds[index - 1]) {
        ctx.addIssue({
          code: "custom",
          path: ["seconds", index],
          message: "Track seconds must be strictly increasing",
        });
        break;
      }
    }
  });

export const flightHighlightSchema = z.object({
  kind: z.enum(flightHighlightKinds),
  timeMs: z.number().finite(),
  value: z.number().finite(),
});

export const flightBoundsSchema = z.tuple([
  z.number().finite().min(-180).max(180),
  z.number().finite().min(-90).max(90),
  z.number().finite().min(-180).max(180),
  z.number().finite().min(-90).max(90),
]);

export const flightSummarySchema = z.object({
  id: rowIdSchema,
  pilotName: z.string().trim().min(1).max(120),
  flightDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  bounds: flightBoundsSchema,
  pilotId: rowIdSchema.optional(),
  title: z.string().trim().min(1).max(120).nullable().optional(),
  wing: z.string().trim().min(1).max(80).nullable().optional(),
  notes: z.string().trim().min(1).max(240).nullable().optional(),
  siteId: rowIdSchema.nullable().optional(),
  siteName: z.string().trim().min(1).max(120).nullable().optional(),
  siteSlug: z.string().trim().min(1).max(120).nullable().optional(),
  regionName: z.string().trim().min(1).max(120).nullable().optional(),
  startMs: z.number().finite().optional(),
  endMs: z.number().finite().optional(),
  durationSeconds: z.number().finite().min(0).optional(),
  trackKm: z.number().finite().min(0).optional(),
  xcKm: z.number().finite().min(0).nullable().optional(),
  xcPoints: z.number().finite().min(0).nullable().optional(),
  xcRouteType: z.string().trim().min(1).max(80).nullable().optional(),
  maxAltitudeM: z.number().finite().optional(),
  maxClimbMs: z.number().finite().optional(),
  maxSinkMs: z.number().finite().optional(),
  maxSpeedKmh: z.number().finite().min(0).optional(),
  highlights: z.array(flightHighlightSchema).optional(),
  isOwn: z.boolean().optional(),
});

export const flightIdInput = z.object({ flightId: rowIdSchema });

export const flightReplayInput = z.object({
  flightId: rowIdSchema,
  compareIds: z
    .array(rowIdSchema)
    .max(MAX_COMPARE_FLIGHTS - 1)
    .optional(),
});

export const flightCompareSearchInput = z.object({
  query: z.string().trim().max(80).default(""),
  site: z.string().trim().max(120).default(""),
  excludeIds: z.array(rowIdSchema).max(MAX_COMPARE_FLIGHTS).default([]),
  limit: z.number().int().min(1).max(30).default(20),
});

// Absent fields stay untouched; null clears title, wing, notes, or siteId.
export const updateFlightInput = z.object({
  flightId: rowIdSchema,
  title: z.string().trim().min(1).max(120).nullable().optional(),
  wing: z.string().trim().min(1).max(80).nullable().optional(),
  notes: z.string().trim().min(1).max(240).nullable().optional(),
  siteId: rowIdSchema.nullable().optional(),
});

export type FlightPatch = Omit<z.infer<typeof updateFlightInput>, "flightId">;

export const ADMIN_FLIGHTS_PAGE_SIZE = 50;

export const adminListFlightsInput = z.object({
  q: z.string().trim().max(120).default(""),
  page: z.number().int().min(1).max(10_000).default(1),
});
