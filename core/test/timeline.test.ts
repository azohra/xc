import { describe, expect, it } from "vitest";
import { createReplayTimeline } from "../src/timeline.js";

const MINUTE = 60_000;

describe("createReplayTimeline", () => {
  it("degenerates to a linear axis for one flight", () => {
    const timeline = createReplayTimeline([{ startMs: 1_000_000, endMs: 1_000_000 + 60 * MINUTE }]);
    expect(timeline.segments).toHaveLength(1);
    expect(timeline.toFraction(1_000_000)).toBe(0);
    expect(timeline.toFraction(1_000_000 + 30 * MINUTE)).toBeCloseTo(0.5);
    expect(timeline.toFraction(1_000_000 + 60 * MINUTE)).toBe(1);
    expect(timeline.toTime(0.25)).toBeCloseTo(1_000_000 + 15 * MINUTE);
    expect(timeline.skipGap(1_000_000 + 10 * MINUTE)).toBe(1_000_000 + 10 * MINUTE);
  });

  it("absorbs short gaps instead of compressing them", () => {
    const timeline = createReplayTimeline([
      { startMs: 0, endMs: 10 * MINUTE },
      { startMs: 12 * MINUTE, endMs: 30 * MINUTE },
    ]);
    expect(timeline.segments).toHaveLength(1);
    expect(timeline.skipGap(11 * MINUTE)).toBe(11 * MINUTE);
  });

  it("compresses dead air to a slim share of the axis", () => {
    const timeline = createReplayTimeline([
      { startMs: 0, endMs: 60 * MINUTE },
      { startMs: 300 * MINUTE, endMs: 360 * MINUTE },
    ]);
    expect(timeline.segments.map(({ gap }) => gap)).toEqual([false, true, false]);
    const [first, gap, second] = timeline.segments;
    expect(first.to - first.from).toBeCloseTo(0.49);
    expect(gap.to - gap.from).toBeCloseTo(0.02);
    expect(second.to).toBe(1);
    expect(timeline.toTime(timeline.toFraction(30 * MINUTE))).toBeCloseTo(30 * MINUTE);
    expect(timeline.toTime(timeline.toFraction(330 * MINUTE))).toBeCloseTo(330 * MINUTE);
  });

  it("skips playback across dead air but leaves live moments alone", () => {
    const timeline = createReplayTimeline([
      { startMs: 0, endMs: 60 * MINUTE },
      { startMs: 300 * MINUTE, endMs: 360 * MINUTE },
    ]);
    expect(timeline.skipGap(90 * MINUTE)).toBe(300 * MINUTE);
    expect(timeline.skipGap(30 * MINUTE)).toBe(30 * MINUTE);
    expect(timeline.skipGap(300 * MINUTE)).toBe(300 * MINUTE);
  });

  it("caps what many gaps may claim together", () => {
    const intervals = Array.from({ length: 12 }, (_, index) => ({
      startMs: index * 120 * MINUTE,
      endMs: index * 120 * MINUTE + 30 * MINUTE,
    }));
    const timeline = createReplayTimeline(intervals);
    const gapTotal = timeline.segments
      .filter(({ gap }) => gap)
      .reduce((sum, { from, to }) => sum + (to - from), 0);
    expect(gapTotal).toBeLessThanOrEqual(0.2 + 1e-9);
  });

  it("merges overlapping flights into one active span", () => {
    const timeline = createReplayTimeline([
      { startMs: 0, endMs: 60 * MINUTE },
      { startMs: 30 * MINUTE, endMs: 90 * MINUTE },
    ]);
    expect(timeline.segments).toHaveLength(1);
    expect(timeline.startMs).toBe(0);
    expect(timeline.endMs).toBe(90 * MINUTE);
  });

  it("clamps outside the scene range", () => {
    const timeline = createReplayTimeline([{ startMs: 1_000, endMs: 2_000 }]);
    expect(timeline.toFraction(0)).toBe(0);
    expect(timeline.toFraction(9_999)).toBe(1);
    expect(timeline.toTime(-1)).toBe(1_000);
    expect(timeline.toTime(2)).toBe(2_000);
  });
});
