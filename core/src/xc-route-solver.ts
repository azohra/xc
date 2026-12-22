import "./ensure-global.js";
import IGCParser from "igc-parser";
import { scoringRules, solver } from "igc-xc-score";
import { routeTypeLabel } from "./format.js";
import { haversineDistanceKm } from "./geo.js";
import { roundTo } from "./math.js";
import type { FlightTrackFile, XcRouteLeg, XcRouteOverlay, XcRouteTurnpoint } from "./types.js";

const FALLBACK_ALTITUDE_M = 1500;
// igc-xc-score throws on shorter flights.
const MIN_SCORABLE_FIXES = 5;
export const HPAC_CLOSURE_LIMIT_M = 400;

export type SolveXContestOptions = {
  /** Trim pre-launch and post-landing ground fixes (default true). */
  trim?: boolean;
  /** Score only fixes at or after this UTC time in epoch milliseconds. */
  startMs?: number;
  /** Score only fixes at or before this UTC time in epoch milliseconds. */
  endMs?: number;
};

export type SolveXcOptions = SolveXContestOptions & {
  /** HPAC/FAI closed-circuit closing gap threshold in metres (default 400). */
  closureLimitM?: number;
};

export type SolvedXcRoutes = {
  /** Highest-scoring XContest route across all categories. */
  best: XcRouteOverlay | null;
  /** Straight-line open distance from the first to the last fix in the window (km). */
  openDistanceKm: number;
  /** Best Free Distance using up to 3 turnpoints. */
  free3Tp: XcRouteOverlay | null;
  /** Best Flat (Free) Triangle with HPAC 400 m closure status. */
  flatTriangle: XcRouteOverlay | null;
  /** Best FAI Triangle (28% rule) with HPAC 400 m closure status. */
  faiTriangle: XcRouteOverlay | null;
};

export type XcSolverPoint = {
  x: number;
  y: number;
  r: number;
};

export type XcSolverLeg = {
  name: string;
  d: number;
  start: XcSolverPoint;
  finish: XcSolverPoint;
};

export type XcSolverScoreInfo = {
  cp?: { d: number; in: XcSolverPoint; out: XcSolverPoint };
  ep?: { start: XcSolverPoint; finish: XcSolverPoint };
  tp?: XcSolverPoint[];
  legs?: XcSolverLeg[];
  distance: number;
  penalty: number;
  score: number;
};

export type XcSolverSolution = {
  bound: number;
  currentUpperBound: number;
  id: number | string;
  opt: {
    scoring: {
      name: string;
      code: string;
      multiplier: number;
      closingDistanceFixed?: number;
      closingDistanceFree?: number;
      closingDistanceRelative?: number;
    };
    flight: IGCParser.IGCFile & {
      filtered: IGCParser.BRecord[];
    };
    launch: number;
    landing: number;
    config: Record<string, unknown>;
  };
  optimal?: boolean;
  processed?: number;
  score?: number;
  scoreInfo?: XcSolverScoreInfo;
  time?: number;
};

function trackToIgcFile(track: FlightTrackFile): IGCParser.IGCFile {
  return {
    date: new Date(track.startMs).toISOString().slice(0, 10),
    numFlight: null,
    pilot: null,
    copilot: null,
    gliderType: null,
    registration: null,
    callsign: null,
    competitionClass: null,
    site: null,
    loggerId: null,
    loggerManufacturer: "Unknown",
    loggerType: null,
    firmwareVersion: null,
    hardwareVersion: null,
    timezone: null,
    geoDatum: null,
    geoDatumAlgorithm: null,
    geoPressureAlgorithm: null,
    task: null,
    fixes: track.seconds.map((second, index) => {
      const timestamp = track.startMs + second * 1000;
      return {
        timestamp,
        time: new Date(timestamp).toISOString().slice(11, 19),
        latitude: track.latitudes[index],
        longitude: track.longitudes[index],
        valid: true,
        pressureAltitude: track.altitudesBaro?.[index] ?? null,
        gpsAltitude: track.altitudes[index],
        extensions: {},
        fixAccuracy: null,
        enl: null,
      };
    }),
    dataRecords: [],
    commentRecords: [],
    security: null,
    errors: [],
  };
}

function loadFlight(
  input: string | FlightTrackFile,
  { startMs = -Infinity, endMs = Infinity }: SolveXContestOptions,
): IGCParser.IGCFile {
  const flight =
    typeof input === "string" ? IGCParser.parse(input, { lenient: true }) : trackToIgcFile(input);
  return {
    ...flight,
    fixes: flight.fixes.filter((fix) => fix.timestamp >= startMs && fix.timestamp <= endMs),
  };
}

// Counts fixes the way igc-xc-score does before it applies its own minimum.
function hasScorableFixes(flight: IGCParser.IGCFile): boolean {
  const valid = flight.fixes.filter((fix) => fix.valid);
  const distinct = valid.filter(
    (fix, index) => index === 0 || valid[index - 1].timestamp !== fix.timestamp,
  );
  return distinct.length >= MIN_SCORABLE_FIXES;
}

function runSolver(
  flight: IGCParser.IGCFile,
  rules: object[],
  options: { trim: boolean },
): XcSolverSolution | undefined {
  if (!hasScorableFixes(flight)) return undefined;
  const iterator = solver(flight, rules, {
    noflight: true,
    trim: options.trim,
  });
  let solution: XcSolverSolution | undefined;
  while (true) {
    const result = iterator.next();
    if (result.value) solution = result.value as unknown as XcSolverSolution;
    if (result.done) break;
  }
  return solution;
}

function solutionToOverlay(
  flightId: string,
  solution: XcSolverSolution | undefined,
  closureLimitM: number,
): XcRouteOverlay | null {
  if (!solution?.optimal || !solution.scoreInfo || solution.score === undefined) return null;

  const filtered = solution.opt.flight.filtered;
  const altFor = (fixIndex: number): number | null => {
    const fix = filtered[fixIndex];
    if (!fix) return null;
    if (typeof fix.gpsAltitude === "number" && Number.isFinite(fix.gpsAltitude)) {
      return fix.gpsAltitude;
    }
    if (typeof fix.pressureAltitude === "number" && Number.isFinite(fix.pressureAltitude)) {
      return fix.pressureAltitude;
    }
    return null;
  };
  const coord3d = (point: XcSolverPoint): [number, number, number] => [
    point.x,
    point.y,
    altFor(point.r) ?? FALLBACK_ALTITUDE_M,
  ];

  const { scoreInfo } = solution;
  const turnpoints: XcRouteTurnpoint[] = [];
  const seenKeys = new Set<string>();
  const pushPoint = (
    label: string,
    point: XcSolverPoint | undefined,
    kind: XcRouteTurnpoint["kind"],
  ) => {
    if (!point) return;
    const key = `${point.x.toFixed(5)},${point.y.toFixed(5)}:${kind}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    turnpoints.push({
      label,
      lngLat: [point.x, point.y],
      altitudeM: altFor(point.r),
      kind,
    });
  };

  if (scoreInfo.ep) pushPoint("Start", scoreInfo.ep.start, "start");
  if (scoreInfo.cp) pushPoint("Close out", scoreInfo.cp.out, "closing-out");
  scoreInfo.tp?.forEach((point, index) => {
    pushPoint(`TP${index + 1}`, point, "turnpoint");
  });
  if (scoreInfo.cp) pushPoint("Close in", scoreInfo.cp.in, "closing-in");
  if (scoreInfo.ep) pushPoint("Finish", scoreInfo.ep.finish, "finish");

  const legs: XcRouteLeg[] = (scoreInfo.legs ?? []).map((leg) => ({
    name: leg.name,
    distanceKm: roundTo(leg.d, 2),
    from: coord3d(leg.start),
    to: coord3d(leg.finish),
  }));

  const isClosedCourse = Boolean(scoreInfo.cp);
  const closingGapM = scoreInfo.cp ? Math.round(scoreInfo.cp.d * 1000) : null;
  const closingGap =
    scoreInfo.cp && scoreInfo.cp.d > 0.01
      ? {
          from: coord3d(scoreInfo.cp.out),
          to: coord3d(scoreInfo.cp.in),
          distanceKm: roundTo(scoreInfo.cp.d, 2),
        }
      : null;

  return {
    flightId,
    routeType: routeTypeLabel(solution.opt.scoring.name) ?? solution.opt.scoring.name,
    distanceKm: roundTo(scoreInfo.distance, 2),
    points: roundTo(solution.score, 2),
    turnpoints,
    legs,
    closingGap,
    closingGapM,
    fai400mClosed: isClosedCourse && closingGapM !== null ? closingGapM <= closureLimitM : null,
  };
}

/** Runs the XContest optimizer against IGC text or a parsed track and returns the raw solver
 *  result, or undefined when fewer than 5 valid fixes with distinct times are in the window. */
export function solveXContest(
  input: string | FlightTrackFile,
  options: SolveXContestOptions = {},
): XcSolverSolution | undefined {
  return runSolver(loadFlight(input, options), scoringRules.XContest, {
    trim: options.trim ?? true,
  });
}

/** Extracts the optimal scored XContest route overlay (with HPAC 400 m closure check), or
 *  null when the window holds too few fixes to score. */
export function extractXcRouteOverlay(
  flightId: string,
  input: string | FlightTrackFile,
  options: SolveXcOptions = {},
): XcRouteOverlay | null {
  const closureLimitM = options.closureLimitM ?? HPAC_CLOSURE_LIMIT_M;
  return solutionToOverlay(flightId, solveXContest(input, options), closureLimitM);
}

/** Solves Open Straight Distance, Free 3-TP, Flat Triangle, and FAI Triangle routes
 *  individually plus the overall best XContest score, including HPAC 400 m closure status.
 *  Routes are null when the window holds too few fixes to score. */
export function solveXcRoutes(
  flightId: string,
  input: string | FlightTrackFile,
  options: SolveXcOptions = {},
): SolvedXcRoutes {
  const trim = options.trim ?? true;
  const closureLimitM = options.closureLimitM ?? HPAC_CLOSURE_LIMIT_M;
  const flight = loadFlight(input, options);

  const validFixes = flight.fixes.filter((fix) => fix.valid);
  const fixes = validFixes.length >= 2 ? validFixes : flight.fixes;
  const openDistanceKm =
    fixes.length >= 2
      ? roundTo(
          haversineDistanceKm(
            { latitude: fixes[0].latitude, longitude: fixes[0].longitude },
            {
              latitude: fixes[fixes.length - 1].latitude,
              longitude: fixes[fixes.length - 1].longitude,
            },
          ),
          2,
        )
      : 0;

  const xcontestRules = scoringRules.XContest as Array<{ name: string }>;
  const byName = (name: string) => xcontestRules.filter((rule) => rule.name === name);

  const best = solutionToOverlay(
    flightId,
    runSolver(flight, xcontestRules, { trim }),
    closureLimitM,
  );
  const free3Tp = solutionToOverlay(
    flightId,
    runSolver(flight, byName("Free Flight"), { trim }),
    closureLimitM,
  );
  const flatTriangle = solutionToOverlay(
    flightId,
    runSolver(flight, byName("Free Triangle"), { trim }),
    closureLimitM,
  );
  const faiTriangle = solutionToOverlay(
    flightId,
    runSolver(flight, byName("FAI Triangle"), { trim }),
    closureLimitM,
  );

  return {
    best,
    openDistanceKm,
    free3Tp,
    flatTriangle,
    faiTriangle,
  };
}
