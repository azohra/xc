# @azohra/xc.core

## 0.3.0

### Minor Changes

- Steady the Pilot view (`fpv`) camera and let applications read and recentre the pilot's head.

  **Added**

  - `CameraController` has optional `recenter()` and `look()` methods, which the `fpv` controller implements.
  - The `CameraView` type describes where Pilot view points.
  - `CameraPose.clampTargetToGround`: set it to `false` when the look-at target is only a direction and may sit below the terrain.
  - `SceneCamera.verticalFovDeg`.
  - `PILOT_EYES`, `PILOT_LOOK_AHEAD_M`, and `PILOT_PITCH_DEFAULT_DEG`.

  **Changed (breaking)**

  - The `fpv` pose rolls with 28% of the wing's bank and 45% of its pitch, and eases into turns, where it used to follow the wing exactly. The eyes still move rigidly with the harness. If you drew an attitude display from `pose.roll`, use `bankDeg` for the wing's own bank.
  - The eyes sit at `[-0.4, 0, 0.86]` in the glider's body frame. The default vertical field of view is 78° (was 90°), with a range of 40° to 98°, and the head can pitch up to 160° (`PILOT_PITCH_MAX_DEG`, was 130°) to see the wing.

## 0.2.0

### Minor Changes

- Score parsed tracks and time windows, simplify tracks for maps, and remove one application's logbook and admin schemas.

  **Added**

  - `solveXContest`, `solveXcRoutes`, and `extractXcRouteOverlay` accept a `FlightTrackFile` as well as IGC text, and take optional inclusive `startMs` and `endMs` UTC limits.
  - `simplifyTrackLine` reduces a track to a `[longitude, latitude]` line within `toleranceKm` (default 0.08), optionally capped at `maxPoints`.

  **Changed**

  - Flights or windows with fewer than five valid fixes at distinct times no longer throw from the scoring functions. `solveXContest` returns `undefined`, `extractXcRouteOverlay` returns `null`, and `solveXcRoutes` returns `null` routes with `openDistanceKm`.

  **Removed (breaking)**

  - Flight-book helpers: every `flightBook*`, `FlightBook*`, `explicitFlightBook*`, `defaultFlightBookDirection`, `resolveEffectiveFlightBookYear`, `ALL_FLIGHT_YEARS`, `FLIGHT_BOOK_PAGE_SIZE`, and `FLIGHT_BOOK_DAYS_PER_PAGE` export.
  - Request schemas: `flightIdInput`, `flightReplayInput`, `flightCompareSearchInput`, `updateFlightInput`, `FlightPatch`, `adminListFlightsInput`, and `ADMIN_FLIGHTS_PAGE_SIZE`.
  - The `ReplayClubSite` alias.

  To migrate, define the request schemas and flight-book helpers in your application, building on `rowIdSchema` and `MAX_COMPARE_FLIGHTS`, which are still exported. Replace `ReplayClubSite` with `ReplaySite`.

## 0.1.1

### Patch Changes

- Publish from CI with npm trusted publishing, so each release carries a provenance statement linking it to the commit and workflow that built it.

## 0.1.0

Initial release: shared free-flight types, Zod validation schemas, geodetic and
solar math, IGC parsing, thermal/glide/wind analysis, multi-pilot replay math,
camera controllers, XContest route scoring, and XCTrack/SeeYou task export.
