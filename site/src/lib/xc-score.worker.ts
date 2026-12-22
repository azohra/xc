import { extractXcRouteOverlay } from "@azohra/xc.core/scoring";
import type { XcRouteOverlay } from "@azohra/xc.core";

export interface XcScoreRequest {
  seq: number;
  flightId: string;
  igcText: string;
}

export interface XcScoreResponse {
  seq: number;
  route: XcRouteOverlay | null;
  error?: string;
}

self.addEventListener("message", (event: MessageEvent<XcScoreRequest>) => {
  const { seq, flightId, igcText } = event.data;
  try {
    const route = extractXcRouteOverlay(flightId, igcText);
    const response: XcScoreResponse = { seq, route };
    self.postMessage(response);
  } catch (err) {
    const response: XcScoreResponse = {
      seq,
      route: null,
      error: err instanceof Error ? err.message : "Failed to score XContest route.",
    };
    self.postMessage(response);
  }
});
