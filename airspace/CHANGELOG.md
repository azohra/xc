# @azohra/xc.airspace

## 0.3.0

### Minor Changes

- Identify the zone behind each airspace prism, and make volumes more transparent.

  **Added (breaking)**

  - `AirspacePrism.zoneId` and `AirspaceHoverInfo.id` hold the source feature's `properties.id`, which every part of a multi-polygon shares. `AirspacePrism.id` is still unique to each part. Both new fields are required, so add them to any prism or hover info you build by hand.

  **Fixed**

  - A numeric `properties.id` is kept, as a string, instead of being replaced by a generated id.

  **Changed**

  - `airspaceCategoryStyle` fills are more transparent and most outlines are slightly softer.

## 0.2.0

### Minor Changes

- Read OpenAir altitudes such as `2500MSL` in feet, and make airspace volumes easier to see.

  **Fixed (breaking)**

  - `parseOpenAir` and `parseOpenAirAltitudeM` read a bare number before `MSL` or `AMSL` as feet. `2500MSL` is now 762 m; it used to parse as 2,500 m, which placed floors and ceilings more than three times too high. A number is in metres only with an `M` of its own, such as `1500M` or `1500M MSL`. If your files write metres as `1500MSL`, change them to `1500M MSL`.
  - An `AGL`, `GND`, or `SFC` written directly after its number, such as `700AGL`, now adds `defaultGroundBaselineM`.

  Collections you parsed and stored with an earlier version keep the old heights, so parse those files again.

  **Added**

  - `AirspaceCeilingSheet.lattice`: interior line segments for the Class B ceiling sheet. The type requires it, so add `lattice: []` to any sheet you build by hand.

  **Changed**

  - `airspaceCategoryStyle` colours are stronger, and the Class B sheet's label reads `12,500 ft · Class B`.

### Patch Changes

- Updated dependencies:
  - @azohra/xc.core@0.3.0

## 0.1.2

### Patch Changes

- Updated dependencies:
  - @azohra/xc.core@0.2.0

## 0.1.1

### Patch Changes

- Publish from CI with npm trusted publishing, so each release carries a provenance statement linking it to the commit and workflow that built it.

- Updated dependencies:
  - @azohra/xc.core@0.1.1

## 0.1.0

Initial release: pure TypeScript OpenAir `.air` parser and filtered exporter,
DAH Issue 324 airspace normalization and 3D prism geometry builder, fast 0.5°
spatial airspace clearance index, and HPAC/FAI flight compliance auditor.
