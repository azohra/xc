---
"@azohra/xc.airspace": minor
---

Identify the zone behind each airspace prism, and make volumes more transparent.

**Added (breaking)**

- `AirspacePrism.zoneId` and `AirspaceHoverInfo.id` hold the source feature's `properties.id`, which every part of a multi-polygon shares. `AirspacePrism.id` is still unique to each part. Both new fields are required, so add them to any prism or hover info you build by hand.

**Fixed**

- A numeric `properties.id` is kept, as a string, instead of being replaced by a generated id.

**Changed**

- `airspaceCategoryStyle` fills are more transparent and most outlines are slightly softer.
