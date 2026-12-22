---
"@azohra/xc.replay": minor
---

Redraw the glider and its cockpit, keep Pilot view in step with the wing, and outline airspace volumes.

**Added**

- `ReplaySceneState.onCameraViewChange` reports where Pilot view points, for a cockpit display.
- `FlightReplayScene.recenterLook()`, and double-click in Pilot view, ease the pilot's head back to straight ahead.
- `cockpitPodMesh` (pod, flight deck, risers, and brake toggles) and `pilotBodyMesh` (torso, helmet, and arms).
- Airspace volumes have vertical edges and light up under the pointer, and the Class B sheet has a lattice and corner labels.

**Fixed**

- Gliders no longer lag behind the camera in the tracking views.
- In Safari, a level gaze could throw the Pilot view camera 80 m into the air.
- Terrain no longer pulls the pilot's gaze upward near the ground.
- Suspension lines in Pilot view are smooth and keep an even width.

**Changed (breaking)**

- `pilotMesh` is replaced by `cockpitPodMesh` and `pilotBodyMesh`. Draw both for the whole pilot, or only the cockpit from the pilot's seat.
- `lineMesh` is removed. Draw `suspensionLines` with a line layer instead.
- `suspensionLines` returns `SuspensionLine` objects (`from`, `to`, `row`, and `stage`) instead of `[from, to]` pairs.
