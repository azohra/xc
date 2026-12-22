# @azohra/xc.replay

Browser 3D paragliding flight replay engine for xc by Azohra, built on MapLibre
GL and deck.gl. Renders full-resolution 1-second flight tracks in zero-copy
binary WebGL buffers alongside procedural glider meshes, ghost races, 3D
airspace prisms, thermal spines, launch/LZ pins, scored XC routes, and Web
Audio variometer synthesis.

## Install

```sh
pnpm add @azohra/xc.replay maplibre-gl
```

## Entry points

| Subpath | Contents |
| --- | --- |
| `@azohra/xc.replay` | Complete browser replay barrel: procedural glider meshes, deck.gl layer builders, MapLibre camera projection helpers, Web Audio variometer synthesizer, and `FlightReplayScene` |
| `@azohra/xc.replay/scene` | `FlightReplayScene`, pluggable `ReplayStyleProvider`, keyless AWS Mapzen Terrarium + Esri / OpenFreeMap defaults (`createOpenStyleProvider`), and MapTiler factory (`createMaptilerStyleProvider`) |
| `@azohra/xc.replay/deck` | Lazy `loadDeck()`, rolled/FOV-aware `CameraView`, `buildTrackData()` (`BinaryTrackLines`), `lastRevealedVertex()`, `scalePoses()`, and deck.gl layer builders for tracks, ghost races, thermals, airspace prisms, sites, XC routes, tow roads, planned routes, and reach contours |
| `@azohra/xc.replay/audio` | Web Audio variometer synthesizer (`createVarioAudio`, `varioToneFor`, `VARIO_AUDIO_MAX_SPEED`) |

## Documentation

Package docs live in [`docs/index.mdx`](docs/index.mdx) and at
<https://xc.azohra.com/docs/replay/>.

MIT (c) Justin Watts
