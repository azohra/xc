---
"@azohra/xc.replay": minor
---

Rig the glider as a modern 2.5-liner, draw airspace as clear glass, and let applications respond to clicks on it.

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
