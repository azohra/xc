import { defineConfig } from "tsdown";

/* Unbundled, in-place emit: keeps sibling packages from resolving a half-cleaned dist. */
export default defineConfig({
  entry: [
    "src/index.ts",
    "src/scene.ts",
    "src/vario-audio.ts",
    "src/deck.ts",
    "src/deck-bundle.ts",
    "src/glider-mesh.ts",
    "src/map-camera.ts",
  ],
  unbundle: true,
  clean: false,
  fixedExtension: false,
  dts: true,
});
