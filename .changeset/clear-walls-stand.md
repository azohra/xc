---
"@azohra/xc.airspace": minor
---

Read OpenAir altitudes such as `2500MSL` in feet, and make airspace volumes easier to see.

**Fixed (breaking)**

- `parseOpenAir` and `parseOpenAirAltitudeM` read a bare number before `MSL` or `AMSL` as feet. `2500MSL` is now 762 m; it used to parse as 2,500 m, which placed floors and ceilings more than three times too high. A number is in metres only with an `M` of its own, such as `1500M` or `1500M MSL`. If your files write metres as `1500MSL`, change them to `1500M MSL`.
- An `AGL`, `GND`, or `SFC` written directly after its number, such as `700AGL`, now adds `defaultGroundBaselineM`.

Collections you parsed and stored with an earlier version keep the old heights, so parse those files again.

**Added**

- `AirspaceCeilingSheet.lattice`: interior line segments for the Class B ceiling sheet. The type requires it, so add `lattice: []` to any sheet you build by hand.

**Changed**

- `airspaceCategoryStyle` colours are stronger, and the Class B sheet's label reads `12,500 ft · Class B`.
