import { parseOpenAir, type AirspaceHoverInfo } from "@azohra/xc.airspace";
import { generateFilteredOpenAir } from "@azohra/xc.airspace/openair";
import {
  createReplay,
  createReplayClock,
  formatAltitude,
  formatCompactFlightDuration,
  formatSpeed,
  formatVario,
  type Replay,
  type ReplayCameraMode,
  type ReplayClock,
  type XcRouteOverlay,
} from "@azohra/xc.core";
import { generateCup, generateXctsk } from "@azohra/xc.core/instruments";
import type {
  FlightReplayScene,
  OpenReplayMapStyleId,
  ReplaySceneState,
  ReplayTheme,
} from "@azohra/xc.replay/scene";
import {
  SAMPLE_FLIGHT_LABEL,
  airspaceBadgeState,
  analyzePlaygroundFlight,
  applyScoredRoute,
  formatReplayFlightLabel,
  formatRouteMeta,
  formatStatusText,
  formatThermalsMeta,
  render2dMapSvg,
  renderAirspaceSummaryHtml,
  renderBarogramSvg,
  renderMetaHtml,
  renderMetricsHtml,
  renderThermalsRowsHtml,
  type PlaygroundFlightModel,
} from "./playground-model";
import { SAMPLE_CORRIDOR_OPENAIR, buildSampleRidgePrairieIgc } from "./sample-flight";
import type { XcScoreRequest, XcScoreResponse } from "./xc-score.worker";

function triggerDownload(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function hasWebGl2(): boolean {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function currentTheme(): ReplayTheme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function ensureMapLibreCss(): Promise<void> {
  if (document.getElementById("pg-maplibre-css")) return Promise.resolve();
  return import("maplibre-gl/dist/maplibre-gl.css?url").then(({ default: href }) => {
    if (document.getElementById("pg-maplibre-css")) return;
    return new Promise<void>((resolve) => {
      const link = document.createElement("link");
      link.id = "pg-maplibre-css";
      link.rel = "stylesheet";
      link.href = href;
      link.onload = () => resolve();
      link.onerror = () => resolve();
      document.head.append(link);
    });
  });
}

function readPrecomputedSampleRoute(): XcRouteOverlay | null {
  const el = document.getElementById("pg-initial-route");
  if (!el?.textContent) return null;
  try {
    const parsed: unknown = JSON.parse(el.textContent);
    if (parsed && typeof parsed === "object" && "routeType" in parsed) {
      return parsed as XcRouteOverlay;
    }
    return null;
  } catch {
    return null;
  }
}

export function initPlayground(): void {
  const sampleAirspace = parseOpenAir(SAMPLE_CORRIDOR_OPENAIR);

  // ---- Tabs ----
  const tabButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[role="tab"][data-pg-tab]'),
  );
  const tabPanels = Array.from(
    document.querySelectorAll<HTMLElement>('[role="tabpanel"][data-pg-panel]'),
  );

  // ---- Tab 1 elements ----
  const dropzone = document.getElementById("igc-dropzone");
  const fileInput = document.getElementById("igc-file-input") as HTMLInputElement | null;
  const loadSampleBtn = document.getElementById("igc-load-sample");
  const dlXctskBtn = document.getElementById("igc-dl-xctsk") as HTMLButtonElement | null;
  const dlCupBtn = document.getElementById("igc-dl-cup") as HTMLButtonElement | null;
  const dlAirBtn = document.getElementById("igc-dl-air") as HTMLButtonElement | null;
  const igcStatus = document.getElementById("igc-status");
  const metaList = document.getElementById("igc-meta-list");
  const airspaceBadge = document.getElementById("igc-airspace-badge");
  const airspaceSummary = document.getElementById("igc-airspace-summary");
  const igcMetrics = document.getElementById("igc-metrics");
  const barogramEl = document.getElementById("igc-barogram");
  const trackMapEl = document.getElementById("igc-trackmap");
  const routeMetaEl = document.getElementById("igc-route-meta");
  const thermalsMetaEl = document.getElementById("igc-thermals-meta");
  const thermalsBody = document.getElementById("igc-thermals-body");

  // ---- Tab 2 (3D Replay) elements ----
  const replayFlightLabel = document.getElementById("replay-flight-label");
  const replayCanvas = document.getElementById("replay-canvas") as HTMLDivElement | null;
  const replayLoadingEl = document.getElementById("replay-loading");
  const replayFallback = document.getElementById("replay-fallback");
  const replayFallbackReason = document.getElementById("replay-fallback-reason");
  const replayBackBtn = document.getElementById("replay-back-to-igc");
  const replayPlayBtn = document.getElementById("replay-play-btn") as HTMLButtonElement | null;
  const replayScrubber = document.getElementById("replay-scrubber") as HTMLInputElement | null;
  const replayTimeOut = document.getElementById("replay-time-out");
  const replayHudAlt = document.getElementById("replay-hud-alt");
  const replayHudVario = document.getElementById("replay-hud-vario");
  const replayHudSpeed = document.getElementById("replay-hud-speed");
  const replayHoverAirspace = document.getElementById("replay-hover-airspace");
  const replayAirspaceBtn = document.getElementById(
    "replay-airspace-toggle",
  ) as HTMLButtonElement | null;
  const replayFitBtn = document.getElementById("replay-fit-btn") as HTMLButtonElement | null;
  const cameraBtns = Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-replay-camera]"),
  );
  const styleBtns = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-replay-style]"));
  const speedBtns = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-replay-speed]"));

  // ---- Shared state ----
  let activeTab = "igc";
  let activeFlight: PlaygroundFlightModel | null = null;
  let cachedSampleModel: PlaygroundFlightModel | null = null;
  let replayScene: FlightReplayScene | null = null;
  let replayMounting = false;
  let replayDirty = false;
  let activeReplay: Replay | null = null;
  let activeClock: ReplayClock | null = null;
  let clockUnsub: (() => void) | null = null;
  let activeCameraMode: ReplayCameraMode = "free";
  let activeStyleId: OpenReplayMapStyleId = "satellite";
  let activeSpeed = 10;
  let showAirspace = true;
  let cameraResetToken = 0;
  let fitBoundsToken = 0;
  let scoreWorker: Worker | null = null;
  let flightSeq = 0;

  const setReplayLoading = (visible: boolean) => {
    if (replayLoadingEl) replayLoadingEl.hidden = !visible;
  };

  const showReplayFallback = (visible: boolean, reason?: string) => {
    if (visible) setReplayLoading(false);
    if (replayFallback) replayFallback.hidden = !visible;
    if (reason && replayFallbackReason) replayFallbackReason.textContent = reason;
  };

  const cancelPendingScoreWorker = () => {
    if (scoreWorker) {
      scoreWorker.terminate();
      scoreWorker = null;
    }
  };

  const updateReplayHud = (tMs: number, playing: boolean) => {
    if (replayPlayBtn) {
      replayPlayBtn.textContent = playing ? "Pause" : "Play";
    }
    if (!activeReplay || !activeFlight) return;
    const spanMs = Math.max(1, activeReplay.endMs - activeReplay.startMs);
    const frac = Math.max(0, Math.min(1, (tMs - activeReplay.startMs) / spanMs));
    if (replayScrubber) {
      replayScrubber.value = String(Math.round(frac * 1000));
    }
    if (replayTimeOut) {
      const elapsedSec = Math.max(0, (tMs - activeReplay.startMs) / 1000);
      const totalSec = spanMs / 1000;
      replayTimeOut.textContent = `${formatCompactFlightDuration(elapsedSec)} / ${formatCompactFlightDuration(totalSec)}`;
    }
    const frame = activeReplay.frameAt(activeFlight.parsed.summary.id, tMs);
    if (replayHudAlt) replayHudAlt.textContent = formatAltitude(frame.altitudeM);
    if (replayHudVario) replayHudVario.textContent = formatVario(frame.varioMs);
    if (replayHudSpeed) replayHudSpeed.textContent = formatSpeed(frame.speedKmh);
  };

  const handleHoverAirspace = (info: AirspaceHoverInfo | null) => {
    if (!replayHoverAirspace) return;
    if (!info) {
      replayHoverAirspace.hidden = true;
      replayHoverAirspace.textContent = "";
      return;
    }
    replayHoverAirspace.hidden = false;
    replayHoverAirspace.textContent = `${info.name} · Class ${info.zoneClass} · ${info.band}`;
  };

  const buildReplayState = (flight: PlaygroundFlightModel): ReplaySceneState => {
    const id = flight.parsed.summary.id;
    return {
      activeBounds: activeReplay?.bounds() ?? flight.parsed.summary.bounds,
      activeFlightId: id,
      analyses: new Map([[id, flight.analysis]]),
      cameraMode: activeCameraMode,
      cameraResetToken,
      clock: activeClock,
      colorFor: () => "#0f7490",
      fitBoundsToken,
      followId: id,
      onFollowPilot: () => {},
      onSeek: (tMs: number) => {
        activeClock?.seek(tMs);
      },
      replay: activeReplay,
      trackColorMode: "performance",
      overlays: {
        curtain: true,
        thermals: true,
        airspace: showAirspace,
        airspaceCeiling: false,
        sites: false,
        tethers: false,
        xcRoute: Boolean(flight.bestRoute),
        ghosts: false,
        relief: 1,
      },
      xcRoute: flight.bestRoute,
      airspaceCollection: sampleAirspace,
      airspaceDayMode: flight.dayMode,
      onHoverAirspace: handleHoverAirspace,
    };
  };

  const resetClockForFlight = (flight: PlaygroundFlightModel) => {
    clockUnsub?.();
    clockUnsub = null;
    activeClock?.dispose();

    const replay = createReplay([{ summary: flight.parsed.summary, file: flight.parsed.track }]);
    const clock = createReplayClock({
      startMs: replay.startMs,
      endMs: replay.endMs,
    });
    clock.setSpeed(activeSpeed);
    const initialMs = replay.startMs + Math.round((replay.endMs - replay.startMs) * 0.14);
    clock.seek(initialMs);

    activeReplay = replay;
    activeClock = clock;
    clockUnsub = clock.subscribe((tMs, playing) => {
      updateReplayHud(tMs, playing);
    });
    updateReplayHud(clock.timeMs, clock.playing);

    if (replayFlightLabel) {
      replayFlightLabel.textContent = formatReplayFlightLabel(flight);
    }
  };

  const syncReplayScene = () => {
    if (!replayScene || !activeFlight || !activeReplay || !activeClock) return;
    replayScene.sync(buildReplayState(activeFlight));
  };

  const ensureReplayMounted = async () => {
    if (!activeFlight || !replayCanvas) return;

    if (!hasWebGl2()) {
      resetClockForFlight(activeFlight);
      showReplayFallback(
        true,
        "WebGL2 is unavailable in this browser session. Use the IGC & airspace tab for 2D charts and compliance checks.",
      );
      return;
    }

    if (replayScene) {
      if (replayDirty) {
        replayDirty = false;
        resetClockForFlight(activeFlight);
        fitBoundsToken += 1;
        syncReplayScene();
      }
      requestAnimationFrame(() => replayScene?.resize());
      return;
    }

    if (replayMounting) return;
    replayMounting = true;

    try {
      showReplayFallback(false);
      setReplayLoading(true);
      resetClockForFlight(activeFlight);

      // Inject MapLibre's stylesheet on demand alongside the 3D scene chunk so
      // the initial IGC tab avoids 70 KB of render-blocking map CSS.
      const [, { FlightReplayScene: SceneCtor, createOpenStyleProvider }] = await Promise.all([
        ensureMapLibreCss(),
        import("@azohra/xc.replay/scene"),
      ]);
      if (!activeFlight || !activeReplay || !activeClock) return;

      replayDirty = false;
      replayScene = new SceneCtor({
        container: replayCanvas,
        initialBounds: activeReplay.bounds(),
        styleId: activeStyleId,
        theme: currentTheme(),
        styleProvider: createOpenStyleProvider(),
        initialReplay: buildReplayState(activeFlight),
        loadMapLibre: async () => {
          const [maplibregl, workerUrlMod] = await Promise.all([
            import("maplibre-gl"),
            import("maplibre-gl/dist/maplibre-gl-worker.mjs?url"),
          ]);
          maplibregl.setWorkerUrl(workerUrlMod.default);
          return maplibregl;
        },
        onStyleFailedChange: (failed) => {
          setReplayLoading(false);
          showReplayFallback(
            failed,
            "Map tiles or WebGL2 failed to load. Check network access or return to the 2D IGC & airspace view.",
          );
        },
      });
      requestAnimationFrame(() => replayScene?.resize());
    } catch (err) {
      showReplayFallback(
        true,
        err instanceof Error ? err.message : "Unable to start the 3D replay scene.",
      );
    } finally {
      replayMounting = false;
    }
  };

  const activateTab = (name: string) => {
    activeTab = name;
    for (const btn of tabButtons) {
      btn.setAttribute("aria-selected", btn.dataset.pgTab === name ? "true" : "false");
    }
    for (const panel of tabPanels) {
      panel.hidden = panel.dataset.pgPanel !== name;
    }
    if (name === "replay") {
      void ensureReplayMounted();
    } else {
      activeClock?.pause();
    }
  };

  for (const btn of tabButtons) {
    btn.addEventListener("click", () => {
      if (btn.dataset.pgTab) activateTab(btn.dataset.pgTab);
    });
  }

  replayBackBtn?.addEventListener("click", () => activateTab("igc"));

  // ---- Replay controls ----
  replayPlayBtn?.addEventListener("click", () => {
    activeClock?.toggle();
  });

  replayScrubber?.addEventListener("input", () => {
    if (!activeReplay || !activeClock) return;
    const frac = Number(replayScrubber.value) / 1000;
    const tMs = activeReplay.startMs + frac * (activeReplay.endMs - activeReplay.startMs);
    activeClock.seek(tMs);
  });

  for (const btn of speedBtns) {
    btn.addEventListener("click", () => {
      const next = Number(btn.dataset.replaySpeed);
      if (!Number.isFinite(next) || next <= 0) return;
      activeSpeed = next;
      for (const b of speedBtns) {
        b.setAttribute("aria-pressed", b === btn ? "true" : "false");
      }
      activeClock?.setSpeed(next);
    });
  }

  for (const btn of cameraBtns) {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.replayCamera as ReplayCameraMode | undefined;
      if (!mode) return;
      activeCameraMode = mode;
      cameraResetToken += 1;
      for (const b of cameraBtns) {
        b.setAttribute("aria-pressed", b === btn ? "true" : "false");
      }
      syncReplayScene();
    });
  }

  for (const btn of styleBtns) {
    btn.addEventListener("click", () => {
      const styleId = btn.dataset.replayStyle as OpenReplayMapStyleId | undefined;
      if (!styleId) return;
      activeStyleId = styleId;
      for (const b of styleBtns) {
        b.setAttribute("aria-pressed", b === btn ? "true" : "false");
      }
      replayScene?.setStyle(styleId);
    });
  }

  replayAirspaceBtn?.addEventListener("click", () => {
    showAirspace = !showAirspace;
    replayAirspaceBtn.setAttribute("aria-pressed", showAirspace ? "true" : "false");
    if (!showAirspace) handleHoverAirspace(null);
    syncReplayScene();
  });

  replayFitBtn?.addEventListener("click", () => {
    replayScene?.fitCurrentView();
  });

  window.addEventListener("xc-theme-change", () => {
    replayScene?.setTheme(currentTheme());
  });

  window.addEventListener("pagehide", () => {
    cancelPendingScoreWorker();
    clockUnsub?.();
    activeClock?.dispose();
    replayScene?.dispose();
    replayScene = null;
  });

  // ---- DOM rendering for Tab 1 ----
  const syncReplayForActiveFlight = (flight: PlaygroundFlightModel) => {
    if (replayScene) {
      if (activeTab === "replay") {
        resetClockForFlight(flight);
        fitBoundsToken += 1;
        syncReplayScene();
      } else {
        activeClock?.pause();
        replayDirty = true;
      }
    } else if (replayFlightLabel) {
      replayFlightLabel.textContent = formatReplayFlightLabel(flight);
    }
  };

  const renderRouteDependentDom = (model: PlaygroundFlightModel, elapsedMs?: number) => {
    if (igcMetrics) igcMetrics.innerHTML = renderMetricsHtml(model);
    if (routeMetaEl) routeMetaEl.textContent = formatRouteMeta(model);
    if (trackMapEl) trackMapEl.innerHTML = render2dMapSvg(model, sampleAirspace);
    const badge = airspaceBadgeState(model);
    if (airspaceBadge) {
      airspaceBadge.className = badge.className;
      airspaceBadge.textContent = badge.text;
    }
    if (airspaceSummary) airspaceSummary.innerHTML = renderAirspaceSummaryHtml(model);
    if (igcStatus) {
      igcStatus.className = model.routePending
        ? "pg-status pg-status--spaced pg-status--busy"
        : "pg-status pg-status--spaced";
      igcStatus.textContent = formatStatusText(model, elapsedMs);
    }
  };

  const renderFlightModelToDom = (model: PlaygroundFlightModel, elapsedMs?: number) => {
    if (metaList) metaList.innerHTML = renderMetaHtml(model);
    if (barogramEl) barogramEl.innerHTML = renderBarogramSvg(model);
    if (thermalsMetaEl) thermalsMetaEl.textContent = formatThermalsMeta(model);
    if (thermalsBody) thermalsBody.innerHTML = renderThermalsRowsHtml(model);
    renderRouteDependentDom(model, elapsedMs);
    if (dlXctskBtn) dlXctskBtn.disabled = false;
    if (dlCupBtn) dlCupBtn.disabled = false;
    if (dlAirBtn) dlAirBtn.disabled = false;
  };

  const scoreRouteInBackground = (
    seq: number,
    flightId: string,
    igcText: string,
    parseMs: number,
  ) => {
    cancelPendingScoreWorker();

    const finishWithRoute = (route: XcRouteOverlay | null) => {
      if (seq !== flightSeq || !activeFlight) return;
      activeFlight = applyScoredRoute(activeFlight, sampleAirspace, route);
      renderRouteDependentDom(activeFlight, parseMs);
      if (replayScene && activeTab === "replay") {
        syncReplayScene();
      } else if (replayScene) {
        replayDirty = true;
      }
    };

    const runFallback = async () => {
      try {
        const { extractXcRouteOverlay } = await import("@azohra/xc.core/scoring");
        const route = extractXcRouteOverlay(flightId, igcText);
        finishWithRoute(route);
      } catch {
        finishWithRoute(null);
      }
    };

    if (typeof Worker === "undefined") {
      void runFallback();
      return;
    }

    try {
      const worker = new Worker(new URL("./xc-score.worker.ts", import.meta.url), {
        type: "module",
      });
      scoreWorker = worker;
      worker.addEventListener("message", (event: MessageEvent<XcScoreResponse>) => {
        if (event.data.seq !== seq) return;
        cancelPendingScoreWorker();
        finishWithRoute(event.data.route);
      });
      worker.addEventListener("error", () => {
        if (scoreWorker === worker) cancelPendingScoreWorker();
        void runFallback();
      });
      const req: XcScoreRequest = { seq, flightId, igcText };
      worker.postMessage(req);
    } catch {
      void runFallback();
    }
  };

  const loadIgcText = (
    igcText: string,
    label: string,
    options?: { precomputedRoute?: XcRouteOverlay | null; skipDomRender?: boolean },
  ) => {
    try {
      cancelPendingScoreWorker();
      const t0 = performance.now();
      flightSeq += 1;
      const seq = flightSeq;
      const flightId = `flight-${seq}`;
      const hasPrecomputed = options?.precomputedRoute !== undefined;

      const model = analyzePlaygroundFlight({
        igcText,
        label,
        flightId,
        airspace: sampleAirspace,
        bestRoute: hasPrecomputed ? options.precomputedRoute : null,
        routePending: !hasPrecomputed,
      });
      const parseMs = Math.max(1, Math.round(performance.now() - t0));

      activeFlight = model;
      syncReplayForActiveFlight(model);

      if (!options?.skipDomRender) {
        renderFlightModelToDom(model, hasPrecomputed ? undefined : parseMs);
      }

      if (!hasPrecomputed) {
        scoreRouteInBackground(seq, flightId, igcText, parseMs);
      }
    } catch (err) {
      if (igcStatus) {
        igcStatus.className = "pg-status pg-status--spaced pg-status--error";
        igcStatus.textContent = err instanceof Error ? err.message : "Failed to parse IGC file.";
      }
    }
  };

  const loadFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        loadIgcText(reader.result, file.name);
      }
    };
    reader.readAsText(file);
  };

  fileInput?.addEventListener("change", () => {
    const f = fileInput.files?.[0];
    if (f) loadFile(f);
  });

  if (dropzone) {
    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("is-dragging");
    });
    dropzone.addEventListener("dragleave", () => {
      dropzone.classList.remove("is-dragging");
    });
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("is-dragging");
      const f = e.dataTransfer?.files?.[0];
      if (f) loadFile(f);
    });
  }

  loadSampleBtn?.addEventListener("click", () => {
    cancelPendingScoreWorker();
    if (cachedSampleModel) {
      flightSeq += 1;
      activeFlight = cachedSampleModel;
      syncReplayForActiveFlight(cachedSampleModel);
      renderFlightModelToDom(cachedSampleModel);
      return;
    }
    loadIgcText(buildSampleRidgePrairieIgc(), SAMPLE_FLIGHT_LABEL, {
      precomputedRoute: readPrecomputedSampleRoute(),
    });
  });

  dlXctskBtn?.addEventListener("click", () => {
    if (!activeFlight) return;
    const slug = activeFlight.label.replace(/\.igc$/i, "");
    triggerDownload(`${slug}.xctsk`, generateXctsk(activeFlight.task), "application/json");
  });

  dlCupBtn?.addEventListener("click", () => {
    if (!activeFlight) return;
    const slug = activeFlight.label.replace(/\.igc$/i, "");
    triggerDownload(`${slug}.cup`, generateCup(activeFlight.task), "text/csv;charset=utf-8");
  });

  dlAirBtn?.addEventListener("click", () => {
    const dayMode = activeFlight?.dayMode ?? "weekend";
    const airText = generateFilteredOpenAir(sampleAirspace, {
      dayMode,
      maxFloorM: 3810,
      headerTitle: "xc by Azohra Playground Sample Corridor",
    });
    triggerDownload(`xc-corridor-${dayMode}.air`, airText, "text/plain;charset=utf-8");
  });

  // Hydrate against the build-time pre-rendered sample flight in ~10 ms without
  // re-running the XContest branch-and-bound solver or triggering a repaint flash.
  const precomputedRoute = readPrecomputedSampleRoute();
  const hasServerRenderedDom = Boolean(igcMetrics && igcMetrics.children.length > 0);
  loadIgcText(buildSampleRidgePrairieIgc(), SAMPLE_FLIGHT_LABEL, {
    precomputedRoute: precomputedRoute ?? undefined,
    skipDomRender: hasServerRenderedDom && precomputedRoute !== null,
  });
  if (activeFlight && precomputedRoute !== null) {
    cachedSampleModel = activeFlight;
  }
}
