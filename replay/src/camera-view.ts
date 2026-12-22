import type { MapView } from "@deck.gl/core";

type MapViewClass = typeof MapView;
type MapViewport = NonNullable<ReturnType<MapView["makeViewport"]>>;

export type CameraViewOptions = {
  fovy: number;
  rollDeg: () => number;
};

export type CameraViewConstructor = new (options: CameraViewOptions) => MapView;

// deck.gl rebuilds its camera from MapLibre's but reads neither its field of
// view nor its roll, so a wide or banked pilot view would part deck.gl's
// layers from the terrain. This view carries both.
export function cameraView(MapViewCtor: MapViewClass): CameraViewConstructor {
  const rollByInstance = new WeakMap<object, () => number>();
  return class CameraView extends MapViewCtor {
    constructor({ fovy, rollDeg }: CameraViewOptions) {
      super({ fovy, id: "maplibre" });
      rollByInstance.set(this, rollDeg);
    }

    override makeViewport(options: Parameters<MapView["makeViewport"]>[0]) {
      const viewport = super.makeViewport(options);
      const rollDeg = rollByInstance.get(this)?.() ?? 0;
      return viewport && rollDeg !== 0 ? rolled(viewport, rollDeg) : viewport;
    }
  };
}

// MapLibre turns the scene by -roll before flipping y into clip space, which is
// +roll in deck.gl's y-up eye space: a positive roll tips both horizons
// counterclockwise, as a head tilted to the right sees them.
function rolled(viewport: MapViewport, rollDeg: number): MapViewport {
  const radians = (rollDeg * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const view = Array.from(viewport.viewMatrixUncentered as ArrayLike<number>);
  for (let column = 0; column < 4; column += 1) {
    const x = view[column * 4];
    const y = view[column * 4 + 1];
    view[column * 4] = cos * x - sin * y;
    view[column * 4 + 1] = sin * x + cos * y;
  }
  const prototype = Object.getPrototypeOf(viewport) as Record<string, unknown>;
  const twin: MapViewport = Object.assign(Object.create(prototype), viewport, {
    _frustumPlanes: {},
  });
  for (const [key, value] of Object.entries(twin)) {
    const method = prototype[key];
    if (typeof value === "function" && typeof method === "function") {
      Object.assign(twin, { [key]: method.bind(twin) });
    }
  }
  (twin as unknown as { _initMatrices(options: object): void })._initMatrices({
    projectionMatrix: viewport.projectionMatrix,
    viewMatrix: view,
  });
  return twin;
}
