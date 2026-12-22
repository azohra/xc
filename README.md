# xc by Azohra

<p align="center"><strong>Open cross-country tools for free flight.</strong><br>
<sub>Pure TypeScript packages for IGC flight logs, 3D airspace auditing, and browser flight replay.</sub></p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/azohra/xc?label=licence" alt="MIT licence"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A5%2022-4a5866" alt="Node 22 or later">
  <img src="https://img.shields.io/badge/types-pure%20TypeScript-4a5866" alt="Pure TypeScript">
</p>

<p align="center">
  <a href="https://xc.azohra.com">Project site</a> ·
  <a href="https://xc.azohra.com/playground/">Playground</a> ·
  <a href="https://xc.azohra.com/docs/">Documentation</a> ·
  <a href="https://meteo.azohra.com">meteo by Azohra</a> ·
  <a href="#contributing">Contributing</a>
</p>

xc by Azohra is an open cross-country software toolkit for free-flight pilots,
clubs, and developers. It parses International Gliding Commission (IGC) flight
logs, analyzes climbs and glides, scores XContest routes, audits tracks against
OpenAir and Canadian airspace datasets, exports instrument task files, and
renders 3D replays in the browser.

`@azohra/xc.core` and `@azohra/xc.airspace` have no DOM or WebGL dependencies
and run in Node 22+, Web Workers, and browsers. `@azohra/xc.replay` runs in
browsers with MapLibre GL and deck.gl.

## Packages

The workspace ships three independently versioned packages under the `@azohra`
scope around a shared `FlightTrackFile` track format.

| Package | Home | What it does |
| --- | --- | --- |
| **`@azohra/xc.core`** | [`core/`](core/) | Shared flight-track types (`FlightTrackFile` v2), lenient IGC parsing (`parseIgcToTrackFile`), thermal, glide, and circling drift-wind analysis (`analyzeFlight`, `computeGlideStats`), multi-pilot replay math, map line simplification (`simplifyTrackLine`), XContest route scoring from IGC text or a parsed track (`solveXcRoutes`), XCTrack (`.xctsk`) and SeeYou (`.cup`) task export, and Zod v4 validation schemas. |
| **`@azohra/xc.airspace`** | [`airspace/`](airspace/) | Plain-text OpenAir (`.air`/`.txt`) parsing and filtered export, NAV CANADA Designated Airspace Handbook (DAH) and National Park GeoJSON normalization, 3D airspace prism geometry, a 0.5° spatial clearance index, and HPAC/FAI flight compliance auditing. |
| **`@azohra/xc.replay`** | [`replay/`](replay/) | Browser 3D flight replay engine built on MapLibre GL and deck.gl: full-resolution binary track rendering, procedural glider meshes, ghost racing, 3D airspace prisms, thermal spines, scored route overlays, tracking cameras, keyless terrain and basemap defaults, and Web Audio variometer synthesis. |

## Install

```sh
pnpm add @azohra/xc.core                 # IGC parsing, analysis, XContest scoring, .xctsk/.cup export
pnpm add @azohra/xc.airspace             # OpenAir and GeoJSON parsing, 3D prisms, spatial index, audit
pnpm add @azohra/xc.replay maplibre-gl   # 3D MapLibre GL and deck.gl flight replay and variometer audio
```

## Parse, analyze, and score an IGC flight

```ts
import { analyzeFlight, computeGlideStats } from "@azohra/xc.core";
import { parseIgcToTrackFile } from "@azohra/xc.core/igc";
import { solveXcRoutes } from "@azohra/xc.core/scoring";

const parsed = parseIgcToTrackFile(igcText, "flight-1");
const analysis = analyzeFlight(parsed.track);
const stats = computeGlideStats(analysis, parsed.track);
const routes = solveXcRoutes("flight-1", igcText);
```

`parseIgcToTrackFile` keeps GNSS altitude (`altitudes`, matching terrain height
in metres above mean sea level, MSL, from digital elevation model tiles)
separate from barometric pressure altitude (`altitudesBaro`, `null` when absent
or unusable). Variometer calculations prefer barometric altitude when present.
`solveXcRoutes` accepts IGC text or a `FlightTrackFile`, optionally limited to a
UTC time window. It computes XContest route geometry and checks Hang Gliding and
Paragliding Association of Canada (HPAC) and Fédération Aéronautique
Internationale (FAI) 400 m closed-circuit closure; formal record ratification
still requires official verification of the original IGC file, cryptographic
G-record, and declarations.

## Audit a flight against OpenAir airspace

```ts
import { auditTrackCompliance } from "@azohra/xc.airspace/audit";
import { parseOpenAir } from "@azohra/xc.airspace/openair";

const airspace = parseOpenAir(openAirText);
const report = auditTrackCompliance(parsed.track, airspace, {
  hasGRecord: parsed.metadata.hasGRecord,
  gRecordLineCount: parsed.metadata.gRecordLineCount,
  xcOverlay: routes.best,
});
```

Airspace layers and compliance reports are post-flight and planning aids. Pilots
flying under visual flight rules (VFR) remain responsible for checking current
aeronautical charts, the DAH, the Canada Flight Supplement (CFS), and active
NOTAMs.

## Interactive playground

Inspect IGC logs, barograms, airspace checks, and 3D flight replays locally in
your browser at [xc.azohra.com/playground](https://xc.azohra.com/playground/).
Full package guides and subpath references live at
[xc.azohra.com/docs](https://xc.azohra.com/docs/).

## Contributing

The [contributor guide](CONTRIBUTING.md) covers workspace setup via `mise`,
repository checks (`mise run check`), conventions, and package change intents.
[BRAND.md](BRAND.md) documents naming and domain language rules. Maintainer
release workflows are documented in [RELEASING.md](RELEASING.md).

## Licence

Code is [MIT licensed](LICENSE).

<p align="center">Made with <strong>♥</strong> by Justin Watts.</p>
