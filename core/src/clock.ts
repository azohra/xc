import { clamp } from "./math.js";

export const replaySpeeds = [1, 2, 5, 10, 25, 50, 100] as const;

// A stall (tab hidden, re-tessellation) must not teleport the pilot: wall-clock
// frame deltas are clamped before the speed multiplier applies.
const MAX_FRAME_DELTA_MS = 100;

export type ReplayClock = {
  playing: boolean;
  speed: number;
  timeMs: number;
  play(): void;
  pause(): void;
  toggle(): void;
  setSpeed(multiplier: number): void;
  // clamps to [startMs, endMs]; does not change playing
  seek(tMs: number): void;
  subscribe(listener: (tMs: number, playing: boolean) => void): () => void;
  dispose(): void;
};

type AnimationFrameHost = {
  requestAnimationFrame?: (cb: (now: number) => void) => number;
  cancelAnimationFrame?: (id: number) => void;
};

function defaultRaf(cb: (now: number) => void): number {
  const host = globalThis as unknown as AnimationFrameHost;
  if (typeof host.requestAnimationFrame === "function") {
    return host.requestAnimationFrame(cb);
  }
  const timer = setTimeout(() => cb(Date.now()), 16);
  return timer as unknown as number;
}

function defaultCaf(id: number): void {
  const host = globalThis as unknown as AnimationFrameHost;
  if (typeof host.cancelAnimationFrame === "function") {
    host.cancelAnimationFrame(id);
    return;
  }
  clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
}

export function createReplayClock(options: {
  startMs: number;
  endMs: number;
  // Applied while playing: a time landing in dead air (no pilot airborne)
  // answers with the next active moment. Seeks stay raw so scrubbing can
  // still park anywhere.
  skipForward?: (tMs: number) => number;
  // Injectable for tests; defaults to requestAnimationFrame with a Node timer fallback.
  raf?: (cb: (now: number) => void) => number;
  caf?: (id: number) => void;
}): ReplayClock {
  const { startMs, endMs } = options;
  const skipForward = options.skipForward ?? ((tMs: number) => tMs);
  const raf = options.raf ?? defaultRaf;
  const caf = options.caf ?? defaultCaf;

  let playing = false;
  let speed: number = replaySpeeds[0];
  let timeMs = startMs;
  let frameId: number | null = null;
  let lastNow: number | null = null;
  let disposed = false;
  const listeners = new Set<(tMs: number, playing: boolean) => void>();

  const notify = () => {
    for (const listener of listeners) listener(timeMs, playing);
  };

  const stopLoop = () => {
    if (frameId !== null) {
      caf(frameId);
      frameId = null;
    }
    lastNow = null;
  };

  const tick = (now: number) => {
    frameId = null;
    if (!playing) return;
    if (lastNow !== null) {
      const deltaMs = clamp(now - lastNow, 0, MAX_FRAME_DELTA_MS);
      timeMs = Math.min(endMs, skipForward(timeMs + deltaMs * speed));
      if (timeMs >= endMs) {
        playing = false;
        lastNow = null;
        notify();
        return;
      }
      notify();
    }
    lastNow = now;
    frameId = raf(tick);
  };

  const play = () => {
    if (disposed || playing) return;
    if (timeMs >= endMs) timeMs = startMs;
    playing = true;
    lastNow = null;
    frameId = raf(tick);
    notify();
  };

  const pause = () => {
    if (!playing) return;
    playing = false;
    stopLoop();
    notify();
  };

  return {
    get playing() {
      return playing;
    },
    get speed() {
      return speed;
    },
    get timeMs() {
      return timeMs;
    },
    play,
    pause,
    toggle() {
      if (playing) pause();
      else play();
    },
    setSpeed(multiplier) {
      if (multiplier === speed) return;
      speed = multiplier;
      notify();
    },
    seek(tMs) {
      timeMs = clamp(tMs, startMs, endMs);
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      disposed = true;
      playing = false;
      stopLoop();
      listeners.clear();
    },
  };
}
