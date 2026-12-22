const VARIO_CLIMB_THRESHOLD_MS = 0.15;
const VARIO_SINK_THRESHOLD_MS = -1.5;
export const VARIO_AUDIO_MAX_SPEED = 5;

function clampUnit(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export type VarioTone =
  | {
      kind: "silent";
      frequencyHz: number;
      beepDurationMs: number;
      cycleMs: number;
      gain: number;
    }
  | {
      kind: "climb";
      frequencyHz: number;
      beepDurationMs: number;
      cycleMs: number;
      gain: number;
    }
  | {
      kind: "sink";
      frequencyHz: number;
      beepDurationMs: number;
      cycleMs: number;
      gain: number;
    };

/** Maps vertical speed (m/s) to paragliding variometer pitch and cadence. */
export function varioToneFor(varioMs: number): VarioTone {
  if (!Number.isFinite(varioMs)) {
    return { kind: "silent", frequencyHz: 0, beepDurationMs: 0, cycleMs: 0, gain: 0 };
  }
  if (varioMs > VARIO_CLIMB_THRESHOLD_MS) {
    const t = clampUnit((varioMs - VARIO_CLIMB_THRESHOLD_MS) / (5 - VARIO_CLIMB_THRESHOLD_MS));
    const frequencyHz = Math.round(540 + t * 840);
    const cycleMs = Math.round(700 - t * 520);
    const beepDurationMs = Math.round(cycleMs * (0.45 + t * 0.1));
    const gain = 0.08 + t * 0.05;
    return { kind: "climb", frequencyHz, beepDurationMs, cycleMs, gain };
  }
  if (varioMs < VARIO_SINK_THRESHOLD_MS) {
    const t = clampUnit((VARIO_SINK_THRESHOLD_MS - varioMs) / 4.5);
    const frequencyHz = Math.round(310 - t * 140);
    const gain = 0.05 + t * 0.04;
    return { kind: "sink", frequencyHz, beepDurationMs: 0, cycleMs: 0, gain };
  }
  return { kind: "silent", frequencyHz: 0, beepDurationMs: 0, cycleMs: 0, gain: 0 };
}

export type VarioAudioState = {
  airborne: boolean;
  playing: boolean;
  speed: number;
  varioMs: number;
};

export type VarioAudioController = {
  setEnabled(enabled: boolean): void;
  update(state: VarioAudioState): void;
  dispose(): void;
};

/** Zero-dependency Web Audio variometer synthesizer. Off until explicitly enabled
 *  and automatically silences when paused, grounded, backgrounded, or above 5x playback speed. */
export function createVarioAudio(): VarioAudioController {
  let enabled = false;
  let disposed = false;
  let pageHidden = typeof document !== "undefined" ? document.hidden : false;
  let context: AudioContext | null = null;
  let oscillator: OscillatorNode | null = null;
  let gainNode: GainNode | null = null;
  let lastBeepAtMs = 0;
  let activeKind: VarioTone["kind"] = "silent";

  const ensureNodes = () => {
    if (disposed || pageHidden || typeof window === "undefined") return false;
    if (!context) {
      const AudioCtor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return false;
      context = new AudioCtor();
      oscillator = context.createOscillator();
      gainNode = context.createGain();
      oscillator.type = "triangle";
      oscillator.frequency.value = 600;
      gainNode.gain.value = 0;
      oscillator.connect(gainNode);
      gainNode.connect(context.destination);
      oscillator.start();
    }
    if (context.state === "suspended") {
      void context.resume().catch(() => {});
    }
    return true;
  };

  const silence = (suspend = false) => {
    activeKind = "silent";
    if (!context || !gainNode) return;
    const now = context.currentTime;
    gainNode.gain.cancelScheduledValues(now);
    gainNode.gain.setTargetAtTime(0, now, 0.015);
    if (suspend && context.state === "running") {
      void context.suspend().catch(() => {});
    }
  };

  const onVisibilityChange = () => {
    pageHidden = document.hidden;
    if (pageHidden) {
      silence(true);
    }
  };

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  return {
    setEnabled(next) {
      if (disposed) return;
      enabled = next;
      if (!enabled) {
        silence();
        return;
      }
      ensureNodes();
      lastBeepAtMs = 0;
    },
    update({ airborne, playing, speed, varioMs }) {
      if (
        disposed ||
        !enabled ||
        pageHidden ||
        !playing ||
        !airborne ||
        speed > VARIO_AUDIO_MAX_SPEED
      ) {
        if (activeKind !== "silent") silence(pageHidden);
        return;
      }
      if (!ensureNodes() || !context || !oscillator || !gainNode) return;

      const tone = varioToneFor(varioMs);
      if (tone.kind === "silent") {
        if (activeKind !== "silent") silence();
        return;
      }

      const now = context.currentTime;
      if (tone.kind === "sink") {
        oscillator.type = "sine";
        oscillator.frequency.setTargetAtTime(tone.frequencyHz, now, 0.04);
        gainNode.gain.cancelScheduledValues(now);
        gainNode.gain.setTargetAtTime(tone.gain, now, 0.03);
        activeKind = "sink";
        return;
      }

      // Intermittent climb beeps with soft attack/release envelope.
      oscillator.type = "triangle";
      const nowMs = performance.now();
      if (activeKind !== "climb") {
        activeKind = "climb";
        lastBeepAtMs = 0;
      }
      if (nowMs - lastBeepAtMs >= tone.cycleMs) {
        lastBeepAtMs = nowMs;
        oscillator.frequency.setTargetAtTime(tone.frequencyHz, now, 0.012);
        gainNode.gain.cancelScheduledValues(now);
        gainNode.gain.setValueAtTime(gainNode.gain.value, now);
        gainNode.gain.linearRampToValueAtTime(tone.gain, now + 0.012);
        const offAt = now + Math.max(0.05, tone.beepDurationMs / 1000);
        gainNode.gain.setValueAtTime(tone.gain, offAt);
        gainNode.gain.linearRampToValueAtTime(0, offAt + 0.02);
      }
    },
    dispose() {
      disposed = true;
      enabled = false;
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      try {
        oscillator?.stop();
      } catch {
        // Ignore already-stopped oscillators.
      }
      oscillator = null;
      gainNode = null;
      const toClose = context;
      context = null;
      if (toClose) void toClose.close().catch(() => {});
    },
  };
}
