# @azohra/xc.replay

## 0.4.0

### Minor Changes

- Move to deck.gl 10.

  **Changed (breaking)**

  - The six `@deck.gl/*` dependencies are now `^10.0.0`, which brings luma.gl 10, loaders.gl 5, and math.gl 5. `loadDeck()` returns deck.gl 10 classes and the layer builders return deck.gl 10 layers. If your app also imports `@deck.gl/*`, move those packages to 10 in the same update and follow deck.gl's [upgrade guide](https://deck.gl/docs/upgrade-guide#upgrading-to-v10), so that one copy of deck.gl is installed. Apps that only use `FlightReplayScene` need no code changes.

  **Changed**

  - deck.gl 10 is a larger download: about 456 KB gzipped on xc.azohra.com, up from 275 KB. It still loads only when a replay opens.

  **Fixed**

  - `onHoverAirspace` is called with `null` when the pointer leaves the map, so a hover card no longer stays open.

## 0.3.0

### Minor Changes

- Rig the glider as a modern 2.5-liner, draw airspace as clear glass, and let applications respond to clicks on it.

  **Added**

  - `buildAirspaceLayers` takes `onClickAirspace`, called with the clicked zone and the `lngLat` under the pointer. `lngLat` lies on the map plane, not on the wall of a raised volume.
  - `AIRSPACE_PRISMS_LAYER_ID`, `AIRSPACE_PARKS_LAYER_ID`, and `AIRSPACE_PICKABLE_LAYER_IDS`. Pass the last to `overlay.pickMultipleObjects` to find every volume stacked under a point.

  **Changed (breaking)**

  - `suspensionLines` returns a 2.5-liner's rig. Each side has three A mains, three B mains, two C mains that also carry the D row, one stabilo, and one brake main. `SuspensionLine.stage` can now be `"mid"`, between `"main"` and `"gallery"`, and `SuspensionLineRow` can be `"stabilo"`. The brake main is several `"main"` segments joined end to end.

  **Changed**

  - Suspension lines are coloured by riser and thin out towards the wing in every camera mode.
  - The risers are slimmer, with a B/C steering bridge and a grip on the C riser.
  - Airspace volumes no longer have vertical edges, and their top outline is finer.
  - `FlightReplayScene` leaves out zones in `airspaceCollection` whose floor is above 3,800 m. To show them, build the prisms yourself and pass `airspacePrisms`.

### Patch Changes

- Updated dependencies:
  - @azohra/xc.airspace@0.3.0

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
