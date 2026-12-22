# @azohra/xc.airspace

Pure TypeScript aviation airspace toolkit for xc by Azohra. Runs in Node 22+,
Web Workers, and browsers with no DOM or WebGL dependencies. Parses and exports
OpenAir `.air` files, normalizes NAV CANADA Designated Airspace Handbook (DAH)
and National Park GeoJSON collections into 3D prism geometry, indexes volumes
on a 0.5° spatial grid, and audits recorded IGC tracks for HPAC/FAI compliance.

## Install

```sh
pnpm add @azohra/xc.airspace
```

## Entry points

| Subpath | Contents |
| --- | --- |
| `@azohra/xc.airspace` | Full barrel of airspace types, OpenAir parser and exporter, 3D prism builder, spatial grid index, and compliance auditor |
| `@azohra/xc.airspace/openair` | `parseOpenAir`, `generateFilteredOpenAir`, `parseOpenAirCoord`, `formatOpenAirCoord`, `parseOpenAirAltitudeM` |
| `@azohra/xc.airspace/prisms` | `normalizeAirspaceCollection`, `mergeAirspaceCollections`, `filterAirspaceCollection`, `airspaceCategoryStyle`, `formatAirspaceBand`, `buildAirspace3dPrisms`, `buildClassBCeilingSheet` |
| `@azohra/xc.airspace/grid` | `createAirspaceIndex`, `createEmptyAirspaceIndex`, `isInsideDomesticCanada`, `pointBlocked` |
| `@azohra/xc.airspace/audit` | `auditTrackCompliance`, `auditAirspace`, `detectTowRelease`, `checkUsBorder`, `inferDayModeForTrack` |

## Usage

```ts
import { auditTrackCompliance } from "@azohra/xc.airspace/audit";
import { createAirspaceIndex } from "@azohra/xc.airspace/grid";
import { parseOpenAir } from "@azohra/xc.airspace/openair";
import { buildAirspace3dPrisms } from "@azohra/xc.airspace/prisms";
```

Airspace prisms and audit reports help inspect tracks and datasets, but they do
not replace current aeronautical charts, the DAH, the CFS, or NOTAMs. VFR
pilots remain legally responsible for airspace compliance in flight.

## Documentation

Package docs live in [`docs/index.mdx`](docs/index.mdx) and at
<https://xc.azohra.com/docs/airspace/>.

MIT (c) Justin Watts
