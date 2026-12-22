# @azohra/xc.core

Pure TypeScript foundation for xc by Azohra. Runs in Node 22+, Web Workers, and
browsers with no DOM or WebGL dependencies. Holds the shared `FlightTrackFile`
types, lenient IGC parser, thermal and glide analysis, multi-pilot replay math,
camera controllers, XContest route scoring, instrument task exporters, and Zod
v4 validation schemas.

## Install

```sh
pnpm add @azohra/xc.core
```

## Entry points

| Subpath | Contents |
| --- | --- |
| `@azohra/xc.core` | Track types, math, geodetic and NOAA solar helpers, glider kinematics, thermal/glide/wind analysis, multi-pilot replay engine, sync, clock, timeline, camera controllers, DEM ground sampling, track colour ramps, formatters, track line simplification, instrument exporters, and Zod schemas |
| `@azohra/xc.core/igc` | `parseIgcToTrackFile`, `extractIgcFixes`, `trimGroundFixes`, `decimateFixes`, `IgcParseError` |
| `@azohra/xc.core/scoring` | `solveXContest`, `solveXcRoutes`, `extractXcRouteOverlay`, `HPAC_CLOSURE_LIMIT_M` |
| `@azohra/xc.core/instruments` | `generateXctsk`, `generateCup`, `formatCupLatitude`, `formatCupLongitude`, `DEFAULT_OBSERVATION_RADIUS_M` |
| `@azohra/xc.core/validation` | Zod v4 schemas for `FlightTrackFile`, logged wind, flight summaries, highlights, and bounds |

## Usage

```ts
import { analyzeFlight, createReplay } from "@azohra/xc.core";
import { parseIgcToTrackFile } from "@azohra/xc.core/igc";
import { extractXcRouteOverlay } from "@azohra/xc.core/scoring";
import { generateXctsk, generateCup } from "@azohra/xc.core/instruments";
```

GPS altitude (`altitudes`) stays separate from barometric pressure altitude
(`altitudesBaro`, `null` when absent or unusable). XContest route scores are
calculated with `igc-xc-score` and do not replace formal FAI or HPAC record
ratification.

## Documentation

Package docs live in [`docs/index.mdx`](docs/index.mdx) and at
<https://xc.azohra.com/docs/core/>.

MIT (c) Justin Watts
