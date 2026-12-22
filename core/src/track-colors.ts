import type { FlightAnalysis } from "./analysis.js";
import { clamp } from "./math.js";
import { GLIDE_STOPS, HOLD_RGB, performanceRuns, rgbCss, type Rgb } from "./performance.js";
import type { TrackColorMode } from "./types.js";

const VARIO_STOPS: [ms: number, rgb: Rgb][] = [
  [-4, [239, 68, 68]],
  [-1.5, [249, 115, 22]],
  [0, [148, 163, 184]],
  [1.5, [52, 211, 153]],
  [4, [163, 230, 53]],
];

const ALTITUDE_STOPS: [fraction: number, rgb: Rgb][] = [
  [0, [59, 130, 246]],
  [0.35, [16, 185, 129]],
  [0.7, [245, 158, 11]],
  [1, [240, 249, 255]],
];

const AGL_STOPS: [meters: number, rgb: Rgb][] = [
  [50, [244, 63, 94]],
  [200, [245, 158, 11]],
  [600, [56, 189, 248]],
  [1200, [186, 230, 253]],
];

// Luminescent cool-spectrum ramp for ghost-race tracks: ice cyan on glide,
// electric white-violet in climbs, keeping ghost ribbons visually separate from
// the hero pilot's performance/vario trail.
const GHOST_STOPS: [ms: number, rgb: Rgb][] = [
  [-3, [56, 189, 248]],
  [0, [103, 232, 249]],
  [1.5, [165, 243, 252]],
  [3.5, [224, 231, 255]],
];

function sampleRamp(value: number, stops: readonly [number, Rgb][]): Rgb {
  if (value <= stops[0][0]) return stops[0][1];
  for (let index = 1; index < stops.length; index += 1) {
    const [upper, to] = stops[index];
    if (value <= upper) {
      const [lower, from] = stops[index - 1];
      const t = (value - lower) / (upper - lower);
      return [
        Math.round(from[0] + (to[0] - from[0]) * t),
        Math.round(from[1] + (to[1] - from[1]) * t),
        Math.round(from[2] + (to[2] - from[2]) * t),
      ];
    }
  }
  return stops.at(-1)![1];
}

export function varioRgb(varioMs: number): Rgb {
  return sampleRamp(varioMs, VARIO_STOPS);
}

export function altitudeRgb(altitudeM: number, minAltM: number, maxAltM: number): Rgb {
  const span = Math.max(800, maxAltM - minAltM);
  const fraction = clamp((altitudeM - minAltM) / span, 0, 1);
  return sampleRamp(fraction, ALTITUDE_STOPS);
}

export function aglRgb(aglM: number | null): Rgb {
  if (aglM === null || !Number.isFinite(aglM)) return HOLD_RGB;
  return sampleRamp(Math.max(0, aglM), AGL_STOPS);
}

export function ghostRgb(varioMs: number): Rgb {
  return sampleRamp(varioMs, GHOST_STOPS);
}

export function fixColorsForTrack({
  altitudes,
  analysis,
  groundM,
  mode,
  pilotRgb,
  varioMs,
}: {
  altitudes: ArrayLike<number>;
  analysis: FlightAnalysis | undefined;
  groundM: Float32Array | null;
  mode: TrackColorMode;
  pilotRgb: Rgb;
  varioMs: ArrayLike<number>;
}): Rgb[] {
  const count = altitudes.length;
  if (count === 0) return [];
  if (mode === "pilot") return Array.from({ length: count }, () => pilotRgb);

  if (mode === "ghost") {
    return Array.from({ length: count }, (_, index) => ghostRgb(varioMs[index] ?? 0));
  }

  if (mode === "performance") {
    const colors: Rgb[] = Array.from({ length: count }, () => HOLD_RGB);
    if (!analysis) {
      for (let index = 0; index < count; index += 1) colors[index] = varioRgb(varioMs[index] ?? 0);
      return colors;
    }
    for (const run of performanceRuns(analysis, count)) {
      for (let index = run.startIndex; index <= run.endIndex; index += 1) {
        colors[index] = run.rgb;
      }
    }
    return colors;
  }

  if (mode === "vario") {
    return Array.from({ length: count }, (_, index) => varioRgb(varioMs[index] ?? 0));
  }

  if (mode === "altitude") {
    let minAlt = Infinity;
    let maxAlt = -Infinity;
    for (let index = 0; index < count; index += 1) {
      const value = altitudes[index];
      if (value < minAlt) minAlt = value;
      if (value > maxAlt) maxAlt = value;
    }
    if (!Number.isFinite(minAlt)) return Array.from({ length: count }, () => HOLD_RGB);
    return Array.from({ length: count }, (_, index) =>
      altitudeRgb(altitudes[index], minAlt, maxAlt),
    );
  }

  return Array.from({ length: count }, (_, index) => {
    const ground = groundM?.[index];
    if (ground === undefined || !Number.isFinite(ground)) return HOLD_RGB;
    return aglRgb(altitudes[index] - ground);
  });
}

export const TRACK_COLOR_MODE_OPTIONS: readonly {
  id: TrackColorMode;
  label: string;
  lowLabel: string;
  highLabel: string;
  gradientCss: string | null;
}[] = [
  {
    id: "performance",
    label: "Climb / Glide",
    lowLabel: "Glide 4:1–16:1+",
    highLabel: "Climb",
    gradientCss: `linear-gradient(to right, ${GLIDE_STOPS.map(([, rgb]) => rgbCss(rgb)).join(", ")})`,
  },
  {
    id: "vario",
    label: "Vario",
    lowLabel: "-4 m/s",
    highLabel: "+4 m/s",
    gradientCss: `linear-gradient(to right, ${VARIO_STOPS.map(([, rgb]) => rgbCss(rgb)).join(", ")})`,
  },
  {
    id: "altitude",
    label: "Altitude",
    lowLabel: "Valley",
    highLabel: "Cloudbase",
    gradientCss: `linear-gradient(to right, ${ALTITUDE_STOPS.map(([, rgb]) => rgbCss(rgb)).join(", ")})`,
  },
  {
    id: "agl",
    label: "AGL",
    lowLabel: "50 m",
    highLabel: "1,200 m+",
    gradientCss: `linear-gradient(to right, ${AGL_STOPS.map(([, rgb]) => rgbCss(rgb)).join(", ")})`,
  },
  {
    id: "pilot",
    label: "Pilot",
    lowLabel: "Per-pilot palette",
    highLabel: "",
    gradientCss: null,
  },
  {
    id: "ghost",
    label: "Ghost Race",
    lowLabel: "Glide",
    highLabel: "Climb",
    gradientCss: `linear-gradient(to right, ${GHOST_STOPS.map(([, rgb]) => rgbCss(rgb)).join(", ")})`,
  },
];
