---
"@azohra/xc.replay": minor
---

Move to deck.gl 10.

**Changed (breaking)**

- The six `@deck.gl/*` dependencies are now `^10.0.0`, which brings luma.gl 10, loaders.gl 5, and math.gl 5. `loadDeck()` returns deck.gl 10 classes and the layer builders return deck.gl 10 layers. If your app also imports `@deck.gl/*`, move those packages to 10 in the same update and follow deck.gl's [upgrade guide](https://deck.gl/docs/upgrade-guide#upgrading-to-v10), so that one copy of deck.gl is installed. Apps that only use `FlightReplayScene` need no code changes.

**Changed**

- deck.gl 10 is a larger download: about 456 KB gzipped on xc.azohra.com, up from 275 KB. It still loads only when a replay opens.

**Fixed**

- `onHoverAirspace` is called with `null` when the pointer leaves the map, so a hover card no longer stays open.
