import type { FlightAnalysis } from "./analysis.js";

// One colour language for how a flight went, shared by altitude charts,
// legends, and 3D tracks: climbs in luminous emerald, level flight in alpine
// slate, and each glide by its ground L/D from poor amber through sky cyan to
// high-performance violet.

export type Rgb = [number, number, number];

export const CLIMB_RGB: Rgb = [52, 211, 153];
export const HOLD_RGB: Rgb = [148, 163, 184];

// Glide ratio stops over the ground: sinking air, headwind, and speed bar all
// land in this range so the scale reads the day, not the wing's polar.
export const GLIDE_STOPS: [ratio: number, rgb: Rgb][] = [
  [4, [245, 158, 11]],
  [7, [251, 191, 36]],
  [10, [56, 189, 248]],
  [13, [99, 102, 241]],
  [16, [168, 85, 247]],
];

export function glideRgb(ratio: number | null): Rgb {
  if (ratio === null) return HOLD_RGB;
  if (ratio <= GLIDE_STOPS[0][0]) return GLIDE_STOPS[0][1];
  for (let at = 1; at < GLIDE_STOPS.length; at += 1) {
    const [upper, to] = GLIDE_STOPS[at];
    if (ratio <= upper) {
      const [lower, from] = GLIDE_STOPS[at - 1];
      const t = (ratio - lower) / (upper - lower);
      return [
        Math.round(from[0] + (to[0] - from[0]) * t),
        Math.round(from[1] + (to[1] - from[1]) * t),
        Math.round(from[2] + (to[2] - from[2]) * t),
      ];
    }
  }
  return GLIDE_STOPS.at(-1)![1];
}

export function rgbCss([r, g, b]: Rgb): string {
  return `rgb(${r} ${g} ${b})`;
}

export type PerformanceRun = { startIndex: number; endIndex: number; rgb: Rgb };

/** The flight as contiguous runs of fixes, each in its performance colour:
 *  climbs to their tops, glides by ratio, everything else as level flight. */
export function performanceRuns(analysis: FlightAnalysis, fixCount: number): PerformanceRun[] {
  if (fixCount < 2) return [];
  const colours: Rgb[] = Array.from({ length: fixCount }, () => HOLD_RGB);
  const paint = (from: number, to: number, rgb: Rgb) => {
    for (let index = from; index <= to; index += 1) colours[index] = rgb;
  };
  for (const glide of analysis.glides) {
    paint(glide.startIndex, glide.endIndex, glideRgb(glide.ratio));
  }
  for (const climb of analysis.climbs) {
    paint(climb.startIndex, climb.topIndex, CLIMB_RGB);
  }
  const runs: PerformanceRun[] = [];
  let start = 0;
  for (let index = 1; index <= fixCount; index += 1) {
    if (index < fixCount && colours[index] === colours[start]) continue;
    // Runs share their boundary fix so the line has no gaps.
    runs.push({ endIndex: Math.min(index, fixCount - 1), rgb: colours[start], startIndex: start });
    start = index;
  }
  return runs;
}
