import { afterEach, describe, expect, it, vi } from "vitest";
import { createVarioAudio, varioToneFor } from "../src/vario-audio.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("varioToneFor", () => {
  it("stays silent inside the glide deadband", () => {
    expect(varioToneFor(0).kind).toBe("silent");
    expect(varioToneFor(0.1).kind).toBe("silent");
    expect(varioToneFor(-1.2).kind).toBe("silent");
    expect(varioToneFor(Number.NaN).kind).toBe("silent");
  });

  it("raises climb pitch and speeds up beep cadence as lift strengthens", () => {
    const weak = varioToneFor(0.4);
    const moderate = varioToneFor(2.0);
    const booming = varioToneFor(4.8);
    expect(weak.kind).toBe("climb");
    expect(moderate.kind).toBe("climb");
    expect(booming.kind).toBe("climb");
    expect(moderate.frequencyHz).toBeGreaterThan(weak.frequencyHz);
    expect(booming.frequencyHz).toBeGreaterThan(moderate.frequencyHz);
    expect(moderate.cycleMs).toBeLessThan(weak.cycleMs);
    expect(booming.cycleMs).toBeLessThan(moderate.cycleMs);
  });

  it("drops sink frequency smoothly in stronger sink", () => {
    const mildSink = varioToneFor(-1.8);
    const heavySink = varioToneFor(-4.5);
    expect(mildSink.kind).toBe("sink");
    expect(heavySink.kind).toBe("sink");
    expect(heavySink.frequencyHz).toBeLessThan(mildSink.frequencyHz);
    expect(heavySink.frequencyHz).toBeGreaterThanOrEqual(160);
  });
});

describe("createVarioAudio visibility silencing", () => {
  it("silences and suspends immediately when the tab hides and cleans up listeners on dispose", () => {
    const listeners = new Map<string, Set<() => void>>();
    const doc = {
      hidden: false,
      addEventListener(type: string, fn: () => void) {
        let bucket = listeners.get(type);
        if (!bucket) {
          bucket = new Set();
          listeners.set(type, bucket);
        }
        bucket.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        listeners.get(type)?.delete(fn);
      },
    };
    const gainParam = {
      value: 0,
      cancelScheduledValues: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      setTargetAtTime: vi.fn(),
      setValueAtTime: vi.fn(),
    };
    const osc = {
      type: "triangle",
      frequency: { value: 600, setTargetAtTime: vi.fn() },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
    const suspend = vi.fn().mockResolvedValue(undefined);
    const resume = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn().mockResolvedValue(undefined);
    class FakeAudioContext {
      state: "running" | "suspended" = "running";
      currentTime = 1.25;
      destination = {};
      createOscillator = () => osc;
      createGain = () => ({ gain: gainParam, connect: vi.fn() });
      suspend = () => {
        this.state = "suspended";
        return suspend();
      };
      resume = () => {
        this.state = "running";
        return resume();
      };
      close = close;
    }

    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", { AudioContext: FakeAudioContext });

    const audio = createVarioAudio();
    audio.setEnabled(true);
    audio.update({ airborne: true, playing: true, speed: 1, varioMs: -3.2 });
    expect(osc.type).toBe("sine");
    expect(suspend).not.toHaveBeenCalled();

    // Backgrounding the tab must immediately silence and suspend the AudioContext.
    doc.hidden = true;
    for (const fn of listeners.get("visibilitychange") ?? []) fn();
    expect(suspend).toHaveBeenCalledTimes(1);
    expect(gainParam.setTargetAtTime).toHaveBeenLastCalledWith(0, 1.25, 0.015);

    // Updates arriving while hidden must not resume playback.
    audio.update({ airborne: true, playing: true, speed: 1, varioMs: 3.0 });
    expect(resume).not.toHaveBeenCalled();

    audio.dispose();
    expect(listeners.get("visibilitychange")?.size ?? 0).toBe(0);
    expect(close).toHaveBeenCalledTimes(1);
  });
});
