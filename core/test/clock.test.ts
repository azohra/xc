import { describe, expect, it } from "vitest";
import { createReplayClock, replaySpeeds } from "../src/clock.js";

function manualRaf() {
  let nextId = 1;
  const callbacks = new Map<number, (now: number) => void>();
  return {
    raf: (cb: (now: number) => void) => {
      const id = nextId;
      nextId += 1;
      callbacks.set(id, cb);
      return id;
    },
    caf: (id: number) => {
      callbacks.delete(id);
    },
    step(now: number) {
      const pending = [...callbacks.values()];
      callbacks.clear();
      for (const cb of pending) cb(now);
    },
    pending: () => callbacks.size,
  };
}

function clockAt(startMs = 0, endMs = 100_000) {
  const frames = manualRaf();
  const clock = createReplayClock({ startMs, endMs, raf: frames.raf, caf: frames.caf });
  return { clock, frames };
}

describe("createReplayClock", () => {
  it("starts paused at startMs at the base speed", () => {
    const { clock, frames } = clockAt(5_000);
    expect(clock.playing).toBe(false);
    expect(clock.timeMs).toBe(5_000);
    expect(clock.speed).toBe(replaySpeeds[0]);
    expect(frames.pending()).toBe(0);
  });

  it("advances by wall-clock delta times speed while playing", () => {
    const { clock, frames } = clockAt();
    clock.play();
    frames.step(1_000);
    expect(clock.timeMs).toBe(0);
    frames.step(1_050);
    expect(clock.timeMs).toBe(50);
    clock.setSpeed(10);
    frames.step(1_100);
    expect(clock.timeMs).toBe(550);
    expect(clock.playing).toBe(true);
    expect(frames.pending()).toBe(1);
  });

  it("clamps a stalled frame to 100 ms before applying speed", () => {
    const { clock, frames } = clockAt();
    clock.setSpeed(10);
    clock.play();
    frames.step(0);
    frames.step(5_000);
    expect(clock.timeMs).toBe(100 * 10);
  });

  it("pauses at endMs and notifies", () => {
    const { clock, frames } = clockAt(0, 300);
    const seen: Array<[number, boolean]> = [];
    clock.subscribe((tMs, playing) => seen.push([tMs, playing]));
    clock.setSpeed(100);
    clock.play();
    frames.step(0);
    frames.step(10);
    expect(clock.timeMs).toBe(300);
    expect(clock.playing).toBe(false);
    expect(frames.pending()).toBe(0);
    expect(seen.at(-1)).toEqual([300, false]);
  });

  it("seeks with clamping and notifies without starting playback", () => {
    const { clock, frames } = clockAt(1_000, 2_000);
    const seen: number[] = [];
    clock.subscribe((tMs) => seen.push(tMs));
    clock.seek(500);
    expect(clock.timeMs).toBe(1_000);
    clock.seek(1_500);
    expect(clock.timeMs).toBe(1_500);
    clock.seek(99_999);
    expect(clock.timeMs).toBe(2_000);
    expect(seen).toEqual([1_000, 1_500, 2_000]);
    expect(clock.playing).toBe(false);
    expect(frames.pending()).toBe(0);
  });

  it("jumps over dead air through skipForward while playing, not on seek", () => {
    const frames = manualRaf();
    const clock = createReplayClock({
      startMs: 0,
      endMs: 100_000,
      skipForward: (tMs) => (tMs > 100 && tMs < 50_000 ? 50_000 : tMs),
      raf: frames.raf,
      caf: frames.caf,
    });
    clock.seek(200);
    expect(clock.timeMs).toBe(200);
    clock.seek(0);
    clock.setSpeed(10);
    clock.play();
    frames.step(0);
    frames.step(50);
    expect(clock.timeMs).toBe(50_000);
    expect(clock.playing).toBe(true);
  });

  it("keeps playing across a seek", () => {
    const { clock, frames } = clockAt();
    clock.play();
    frames.step(0);
    clock.seek(50_000);
    expect(clock.playing).toBe(true);
    frames.step(40);
    expect(clock.timeMs).toBe(50_040);
  });

  it("notifies on play, pause, and speed changes", () => {
    const { clock } = clockAt();
    const seen: Array<[number, boolean]> = [];
    clock.subscribe((tMs, playing) => seen.push([tMs, playing]));
    clock.play();
    clock.setSpeed(25);
    clock.pause();
    expect(seen).toEqual([
      [0, true],
      [0, true],
      [0, false],
    ]);
    expect(clock.speed).toBe(25);
  });

  it("toggles between play and pause", () => {
    const { clock, frames } = clockAt();
    clock.toggle();
    expect(clock.playing).toBe(true);
    expect(frames.pending()).toBe(1);
    clock.toggle();
    expect(clock.playing).toBe(false);
    expect(frames.pending()).toBe(0);
  });

  it("restarts from startMs when played at the end", () => {
    const { clock } = clockAt(1_000, 2_000);
    clock.seek(2_000);
    clock.play();
    expect(clock.playing).toBe(true);
    expect(clock.timeMs).toBe(1_000);
  });

  it("stops notifying after unsubscribe", () => {
    const { clock } = clockAt();
    const seen: number[] = [];
    const unsubscribe = clock.subscribe((tMs) => seen.push(tMs));
    clock.seek(10);
    unsubscribe();
    clock.seek(20);
    expect(seen).toEqual([10]);
  });

  it("dispose cancels the frame loop and disables play", () => {
    const { clock, frames } = clockAt();
    const seen: number[] = [];
    clock.subscribe((tMs) => seen.push(tMs));
    clock.play();
    expect(frames.pending()).toBe(1);
    clock.dispose();
    expect(frames.pending()).toBe(0);
    expect(clock.playing).toBe(false);
    clock.play();
    expect(clock.playing).toBe(false);
    expect(frames.pending()).toBe(0);
    expect(seen).toEqual([0]);
  });
});
