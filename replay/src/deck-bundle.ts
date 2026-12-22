// Static named re-exports allow Rollup/Rolldown/tsdown to tree-shake deck.gl to
// only the layers and extensions the 3D flight engine renders.
export { AmbientLight, DirectionalLight, LightingEffect, MapView } from "@deck.gl/core";
export { DataFilterExtension, PathStyleExtension } from "@deck.gl/extensions";
export { TripsLayer } from "@deck.gl/geo-layers";
export {
  ColumnLayer,
  IconLayer,
  LineLayer,
  PathLayer,
  PolygonLayer,
  ScatterplotLayer,
  SolidPolygonLayer,
  TextLayer,
} from "@deck.gl/layers";
export { MapLibreOverlay, MapLibreOverlay as MapboxOverlay } from "@deck.gl/maplibre";
export { SimpleMeshLayer } from "@deck.gl/mesh-layers";
