import "./ensure-global.js";
import IGCParser from "igc-parser";
import { scoringRules, solver } from "igc-xc-score";
import { routeTypeLabel } from "./format.js";
import { haversineDistanceKm } from "./geo.js";
import { roundTo } from "./math.js";
import type { XcRouteLeg, XcRouteOverlay, XcRouteTurnpoint } from "./types.js";

const FALLBACK_ALTITUDE_M = 1500;
export const HPAC_CLOSURE_LIMIT_M = 400;

export type SolveXcOptions = {
  /** Trim pre-launch and post-landing ground fixes (default true). */
  trim?: boolean;
  /** HPAC/FAI closed-circuit closing gap threshold in metres (default 400). */
  closureLimitM?: number;
};

export type SolvedXcRoutes = {
  /** Highest-scoring XContest route across all categories. */
  best: XcRouteOverlay | null;
  /** Straight-line open distance from launch to landing (km). */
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

function runSolver(
  flight: IGCParser.IGCFile,
  rules: object[],
  options: { trim: boolean },
): XcSolverSolution | undefined {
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

/** Runs the XContest optimizer against an IGC string and returns the raw solver result. */
export function solveXContest(
  igcText: string,
  options: { trim?: boolean } = {},
): XcSolverSolution | undefined {
  const flight = IGCParser.parse(igcText, { lenient: true });
  return runSolver(flight, scoringRules.XContest, { trim: options.trim ?? true });
}

/** Extracts the optimal scored XContest route overlay (with HPAC 400 m closure check). */
export function extractXcRouteOverlay(
  flightId: string,
  igcText: string,
  options: SolveXcOptions = {},
): XcRouteOverlay | null {
  const closureLimitM = options.closureLimitM ?? HPAC_CLOSURE_LIMIT_M;
  const solution = solveXContest(igcText, { trim: options.trim ?? true });
  return solutionToOverlay(flightId, solution, closureLimitM);
}

/** Solves Open Straight Distance, Free 3-TP, Flat Triangle, and FAI Triangle routes
 *  individually plus the overall best XContest score, including HPAC 400 m closure status. */
export function solveXcRoutes(
  flightId: string,
  igcText: string,
  options: SolveXcOptions = {},
): SolvedXcRoutes {
  const trim = options.trim ?? true;
  const closureLimitM = options.closureLimitM ?? HPAC_CLOSURE_LIMIT_M;
  const flight = IGCParser.parse(igcText, { lenient: true });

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
