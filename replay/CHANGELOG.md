# @azohra/xc.replay

## 0.2.0

### Minor Changes

- Redraw the glider and its cockpit, keep Pilot view in step with the wing, and outline airspace volumes.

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

### Patch Changes

- Updated dependencies:
  - @azohra/xc.airspace@0.2.0
  - @azohra/xc.core@0.3.0

## 0.1.2

### Patch Changes

- Updated dependencies:
  - @azohra/xc.airspace@0.1.2
  - @azohra/xc.core@0.2.0

## 0.1.1

### Patch Changes

- Publish from CI with npm trusted publishing, so each release carries a provenance statement linking it to the commit and workflow that built it.

- Updated dependencies:
  - @azohra/xc.airspace@0.1.1
  - @azohra/xc.core@0.1.1

## 0.1.0

Initial release: browser 3D paragliding flight replay engine combining
procedural true-scale paraglider meshes, lazy deck.gl layer builders (tracks,
AGL curtain, ghost races, thermal spines/beacons, airspace prisms, sites,
decluttered XC routes, tow roads, planned routes, and ensemble reach contours),
exact 512 px MapLibre perspective camera projection, Web Audio variometer
synthesis, and the pluggable `FlightReplayScene` controller.
