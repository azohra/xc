import { clamp } from "./math.js";

// The multi-pilot replay axis. Real time stays the coordinate system, but
// stretches where nobody is airborne compress to slim markers so a scene of
// barely-overlapping flights still scrubs like a flight, not like a workday.

export const TIMELINE_STEPS = 10_000;

const MIN_GAP_MS = 5 * 60 * 1000;
const GAP_SHARE = 0.02;
const MAX_TOTAL_GAP_SHARE = 0.2;

export type TimeInterval = { startMs: number; endMs: number };

export type TimelineSegment = TimeInterval & {
  gap: boolean;
  // normalized [0, 1] span on the compressed axis
  from: number;
  to: number;
};

export type ReplayTimeline = {
  startMs: number;
  endMs: number;
  segments: TimelineSegment[];
  /** Real time -> [0, 1] on the compressed axis, clamped. */
  toFraction(tMs: number): number;
  /** Compressed-axis [0, 1] -> real time, clamped. */
  toTime(fraction: number): number;
  /** A moment inside dead air answers with the gap's end; anything else is itself. */
  skipGap(tMs: number): number;
};

export function createReplayTimeline(intervals: readonly TimeInterval[]): ReplayTimeline {
  if (intervals.length === 0) throw new Error("Replay timeline needs at least one interval");

  const active = mergeIntervals(intervals);
  const startMs = active[0].startMs;
  const endMs = active[active.length - 1].endMs;

  const segments = buildSegments(active);
  const spanFor = (segment: TimelineSegment) => Math.max(1, segment.endMs - segment.startMs);

  const toFraction = (tMs: number) => {
    const clamped = clamp(tMs, startMs, endMs);
    for (const segment of segments) {
      if (clamped <= segment.endMs) {
        return (
          segment.from +
          ((clamped - segment.startMs) / spanFor(segment)) * (segment.to - segment.from)
        );
      }
    }
    return 1;
  };

  const toTime = (fraction: number) => {
    const clamped = clamp(fraction, 0, 1);
    for (const segment of segments) {
      if (clamped <= segment.to) {
        const width = segment.to - segment.from;
        const within = width > 0 ? (clamped - segment.from) / width : 1;
        return segment.startMs + within * (segment.endMs - segment.startMs);
      }
    }
    return endMs;
  };

  const skipGap = (tMs: number) => {
    for (const segment of segments) {
      if (segment.gap && tMs >= segment.startMs && tMs < segment.endMs) return segment.endMs;
    }
    return tMs;
  };

  return { startMs, endMs, segments, toFraction, toTime, skipGap };
}

function mergeIntervals(intervals: readonly TimeInterval[]): TimeInterval[] {
  const ordered = [...intervals].sort((first, second) => first.startMs - second.startMs);
  const merged: TimeInterval[] = [];
  for (const interval of ordered) {
    const last = merged[merged.length - 1];
    // A short gap between spans is absorbed rather than compressed.
    if (last && interval.startMs <= last.endMs + MIN_GAP_MS) {
      last.endMs = Math.max(last.endMs, interval.endMs);
    } else {
      merged.push({ startMs: interval.startMs, endMs: interval.endMs });
    }
  }
  return merged;
}

function buildSegments(active: readonly TimeInterval[]): TimelineSegment[] {
  const gapCount = active.length - 1;
  const gapShare = gapCount > 0 ? Math.min(GAP_SHARE, MAX_TOTAL_GAP_SHARE / gapCount) : 0;
  const activeShare = 1 - gapShare * gapCount;
  const activeTotalMs = active.reduce((sum, { startMs, endMs }) => sum + (endMs - startMs), 0) || 1;

  const segments: TimelineSegment[] = [];
  let cursor = 0;
  active.forEach((interval, index) => {
    if (index > 0) {
      const previous = active[index - 1];
      segments.push({
        gap: true,
        startMs: previous.endMs,
        endMs: interval.startMs,
        from: cursor,
        to: cursor + gapShare,
      });
      cursor += gapShare;
    }
    const width = ((interval.endMs - interval.startMs) / activeTotalMs) * activeShare;
    segments.push({
      gap: false,
      startMs: interval.startMs,
      endMs: interval.endMs,
      from: cursor,
      to: cursor + width,
    });
    cursor += width;
  });
  // Absorb float drift so the last active segment ends exactly at 1.
  segments[segments.length - 1].to = 1;
  return segments;
}
