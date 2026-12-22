// A true-scale paraglider for the 3D replay, built from a real wing's
// dimensions rather than a model file, so every pilot flies the same honest
// shape in their own colour: a 52-cell cross-country wing of 11.5 m flat span,
// 9.4 m projected, its canopy arcing about 7 m above the pilot, who is the
// track's GPS point.
//
// Body frame (deck.gl's mesh convention): +x forward, +y the pilot's left,
// +z up, metres. getOrientation's [pitch, yaw, roll] then turns it: yaw from
// east counterclockwise, roll lifting the left wing.

import { degreesToRadians } from "@azohra/meteo.core";
import { bankDeg, bodyToLocal, gliderOrientation, pitchDeg, type Vector } from "@azohra/xc.core";

export { bankDeg, bodyToLocal, gliderOrientation, pitchDeg, type Vector };

/** Indexed triangles with unit normals. `shades` is an RGB multiplier of the
 *  layer colour per vertex, so one mesh carries its own light, dark, and
 *  coloured parts. */
export type GliderMesh = {
  indices: Uint32Array;
  normals: Float32Array;
  positions: Float32Array;
  shades: Float32Array;
};

/** Which riser a line loads: `a` to `c` from front to back, `stabilo` off the B
 *  riser to the wingtip, and `brake` to the trailing edge. */
export type SuspensionLineRow = "a" | "b" | "c" | "stabilo" | "brake";

export type SuspensionLine = {
  from: Vector;
  to: Vector;
  row: SuspensionLineRow;
  /** Sheathed `main` lines rise from the risers and fork into finer `mid` lines,
   *  which fork again into the `gallery` lines sewn to the ribs. */
  stage: "main" | "mid" | "gallery";
};

const FLAT_HALF_SPAN_M = 5.75;
const ROOT_CHORD_M = 2.7;
const TIP_CHORD_FRACTION = 0.17;
const ARC_POWER = 1.6;
const ARC_TIP_DEG = 75;
const CANOPY_TOP_M = 7.1;
const LEADING_EDGE_AHEAD = 0.3;
const TRAILING_EDGE_SWEEP_M = 0.16;
const TRAILING_EDGE_SCALLOP_M = 0.035;
const THICKNESS = 0.16;
const CAMBER = 0.03;
const CELLS = 52;
const UPPER_BALLOON = 0.022;
const LOWER_BALLOON = 0.009;

// Panel edges fall on ribs and chord stations, so their outlines stay clean.
const TIP_PANEL_S = 23 / 26;
const NOSE_BAND_U = 0.085;
const NOSE_BAND_SWEEP_FROM_S = 0.5;
const NOSE_BAND_TIP_U = 0.8;
const CENTRE_TAB_CELLS = 1;
const CENTRE_TAB_U: [number, number] = [0.12, 0.3];

const INTAKE_U: [number, number] = [0.012, 0.085];
const INTAKE_DEPTH = 0.6;

const CARABINER: Vector = [-0.08, 0.24, 0.44];
const MAILLON_Y_M = 0.27;
const MAILLON_Z_M = 1.04;
const MAILLON_X: Record<"a" | "b" | "c", number> = { a: 0.05, b: -0.015, c: -0.08 };
const BRAKE_PULLEY: Vector = [-0.1, 0.285, 0.99];
const BRAKE_HANDLE: Vector = [0.02, 0.31, 0.96];
const BRAKE_RING_M = 0.01;
const TOGGLE_KNOT = 0.055;
// Chord positions the lines are sewn to. There is no D riser: the C lines carry
// both the C and D rows.
const ATTACHMENT_U = { a: 0.1, b: 0.34, c: 0.58, d: 0.8, brake: 0.98 };
// Ribs out from the wing's centre, by the main that carries them; each inner
// list is one mid-line. The lightly loaded tip has no C lines.
const INNER_RIBS = [
  [1, 3],
  [5, 7],
];
const MIDDLE_RIBS = [
  [9, 11],
  [13, 15],
];
const OUTER_RIBS = [
  [17, 19],
  [21, 23],
];
const BRAKE_RIBS = [
  [9, 11, 13],
  [15, 17, 19],
  [21, 23, 25],
];
const STABILO_TABS: [rib: number, u: number][] = [
  [25, 0.12],
  [25, 0.52],
  [26, 0.35],
];
// How far up its run each line forks, at the wing's centre and at its tip.
const MAIN_FORK: [number, number] = [0.56, 0.47];
const MID_FORK: [number, number] = [0.84, 0.78];
const STABILO_FORK = 0.86;
const BRAKE_FORK = 0.58;
const BRAKE_FAN_FORK = 0.8;
const BRAKE_BOW_M = 0.14;
const BRAKE_BOW_SEGMENTS = 5;

const RISER_ACCENT: Vector = [0.98, 0.3, 0.2];
const HANDLE_ACCENT: Vector = [0.98, 0.68, 0.12];
const WEBBING = 0.15;
const METAL = 0.78;
const CERAMIC = 0.95;

function add(a: Vector, b: Vector): Vector {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function subtract(a: Vector, b: Vector): Vector {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function scale(v: Vector, k: number): Vector {
  return [v[0] * k, v[1] * k, v[2] * k];
}

function cross(a: Vector, b: Vector): Vector {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a: Vector, b: Vector): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function normalize(v: Vector): Vector {
  const length = Math.hypot(v[0], v[1], v[2]);
  return length > 0 ? scale(v, 1 / length) : [0, 0, 1];
}

function lerp(a: Vector, b: Vector, t: number): Vector {
  return add(a, scale(subtract(b, a), t));
}

const mirrored = ([x, y, z]: Vector, side: number): Vector => [x, y * side, z];

type Shade = number | Vector;
type GridPoint = { point: Vector; shade: Shade };
type MeshBuilder = ReturnType<typeof meshBuilder>;

function meshBuilder() {
  const positions: number[] = [];
  const normals: number[] = [];
  const shades: number[] = [];
  const indices: number[] = [];
  return {
    /** A surface through rows of points, smooth across itself, facing `outward`.
     *  `include` picks the quads to draw; the rest still shape the normals. */
    grid(
      rows: GridPoint[][],
      outward: (row: number, column: number) => Vector,
      include: (row: number, column: number) => boolean = () => true,
    ) {
      const columns = rows[0].length;
      const sums: Vector[] = rows.flatMap((row) => row.map((): Vector => [0, 0, 0]));
      const at = (row: number, column: number) => row * columns + column;
      const placed = new Map<number, number>();
      const place = (row: number, column: number): number => {
        const known = placed.get(at(row, column));
        if (known !== undefined) return known;
        const index = positions.length / 3 + placed.size;
        placed.set(at(row, column), index);
        return index;
      };
      for (let row = 0; row < rows.length - 1; row += 1) {
        for (let column = 0; column < columns - 1; column += 1) {
          const a = rows[row][column].point;
          const b = rows[row + 1][column].point;
          const c = rows[row + 1][column + 1].point;
          const d = rows[row][column + 1].point;
          const face = add(
            cross(subtract(b, a), subtract(c, a)),
            cross(subtract(c, a), subtract(d, a)),
          );
          for (const [r, k] of [
            [row, column],
            [row + 1, column],
            [row + 1, column + 1],
            [row, column + 1],
          ]) {
            sums[at(r, k)] = add(sums[at(r, k)], face);
          }
          if (include(row, column)) {
            const corner = place(row, column);
            const opposite = place(row + 1, column + 1);
            indices.push(corner, place(row + 1, column), opposite);
            indices.push(corner, opposite, place(row, column + 1));
          }
        }
      }
      for (const key of placed.keys()) {
        const row = Math.floor(key / columns);
        const column = key % columns;
        const { point, shade } = rows[row][column];
        let normal = normalize(sums[key]);
        if (dot(normal, outward(row, column)) < 0) normal = scale(normal, -1);
        positions.push(...point);
        normals.push(...normal);
        shades.push(...(typeof shade === "number" ? [shade, shade, shade] : shade));
      }
    },
    build(): GliderMesh {
      return {
        indices: new Uint32Array(indices),
        normals: new Float32Array(normals),
        positions: new Float32Array(positions),
        shades: new Float32Array(shades),
      };
    },
  };
}

function halfThickness(u: number): number {
  return (
    5 *
    THICKNESS *
    (0.2969 * Math.sqrt(u) - 0.126 * u - 0.3516 * u ** 2 + 0.2843 * u ** 3 - 0.1036 * u ** 4)
  );
}

const smoothstep = (from: number, to: number, value: number): number => {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

// --- Canopy -----------------------------------------------------------------

const ARC_SAMPLES = 512;
// Positions across one cell, 0 and 1 on its ribs: bunched there so the ribs
// read as seams and as walls between the open intakes.
const CELL_STATIONS = [0, 0.09, 0.3, 0.5, 0.7, 0.91];
const SPAN_STATIONS = CELLS * CELL_STATIONS.length;
// Lower surface stations, leading edge to trailing edge, doubled at the lips of
// the intakes so the cloth breaks sharply into them.
const LOWER_U = [
  0,
  0.005,
  0.0115,
  INTAKE_U[0],
  0.028,
  0.048,
  0.068,
  INTAKE_U[1],
  0.087,
  CENTRE_TAB_U[0],
  0.18,
  0.24,
  CENTRE_TAB_U[1],
  0.38,
  0.46,
  0.55,
  0.64,
  0.74,
  0.84,
  0.93,
  1,
];
const CHORD_STATIONS = LOWER_U.length - 1;
const NOSE_BAND_STATIONS = 8;

type SpanStation = {
  /** Position across its cell, 0 on the rib. */
  cell: number;
  centre: Vector;
  chord: number;
  leadingEdge: number;
  outward: Vector;
  s: number;
  tangent: Vector;
};

const cellShape = (cell: number): number => Math.abs(Math.sin(cell * Math.PI));

/** How far back the contrasting nose band reaches: a narrow strip along the
 *  leading edge that sweeps back into the wingtip panels. */
function noseBandU(s: number): number {
  return (
    NOSE_BAND_U +
    (NOSE_BAND_TIP_U - NOSE_BAND_U) *
      smoothstep(NOSE_BAND_SWEEP_FROM_S, TIP_PANEL_S, Math.abs(s)) ** 1.6
  );
}

/** Upper surface station `k`: the nose band always ends exactly on one. */
function upperU(s: number, k: number): number {
  const band = noseBandU(s);
  if (k <= NOSE_BAND_STATIONS) return band * (k / NOSE_BAND_STATIONS) ** 2;
  const t = (k - NOSE_BAND_STATIONS) / (CHORD_STATIONS - NOSE_BAND_STATIONS);
  return band + (1 - band) * t;
}

function surfacePoint(station: SpanStation, u: number, side: "upper" | "lower"): Vector {
  const { cell, centre, chord, leadingEdge, outward } = station;
  const billow = cellShape(cell);
  const balloon = Math.sin(Math.PI * u) ** 0.7 * billow * chord;
  const camber = CAMBER * chord * 4 * u * (1 - u);
  const half = halfThickness(u) * chord;
  let offset =
    camber +
    (side === "upper" ? half + UPPER_BALLOON * balloon : -0.55 * half - LOWER_BALLOON * balloon);
  if (side === "lower" && inIntake(cell, u)) offset += INTAKE_DEPTH * 1.55 * half;
  const scallop =
    TRAILING_EDGE_SCALLOP_M * billow * smoothstep(0.85, 1, u) * (chord / ROOT_CHORD_M);
  return [
    leadingEdge - u * chord + scallop,
    centre[1] + outward[1] * offset,
    centre[2] + outward[2] * offset,
  ];
}

const inIntake = (cell: number, u: number): boolean =>
  cell > 0 && u >= INTAKE_U[0] && u <= INTAKE_U[1];

let cachedWingLayout: { interiors: Vector[]; stations: SpanStation[] } | null = null;

function wingLayout() {
  if (cachedWingLayout) return cachedWingLayout;
  const arcTable = [{ down: 0, out: 0 }];
  let out = 0;
  let down = 0;
  for (let i = 0; i < ARC_SAMPLES; i += 1) {
    const dihedral = degreesToRadians(ARC_TIP_DEG) * ((i + 0.5) / ARC_SAMPLES) ** ARC_POWER;
    out += (Math.cos(dihedral) * FLAT_HALF_SPAN_M) / ARC_SAMPLES;
    down += (Math.sin(dihedral) * FLAT_HALF_SPAN_M) / ARC_SAMPLES;
    arcTable.push({ down, out });
  }
  const stations = Array.from({ length: SPAN_STATIONS + 1 }, (_, i): SpanStation => {
    const cell = CELL_STATIONS[i % CELL_STATIONS.length];
    const s = ((Math.floor(i / CELL_STATIONS.length) + cell) / CELLS) * 2 - 1;
    const magnitude = Math.abs(s);
    const index = Math.min(ARC_SAMPLES - 1, Math.floor(magnitude * ARC_SAMPLES));
    const t = magnitude * ARC_SAMPLES - index;
    const stationOut = arcTable[index].out + (arcTable[index + 1].out - arcTable[index].out) * t;
    const stationDown =
      arcTable[index].down + (arcTable[index + 1].down - arcTable[index].down) * t;
    const dihedral = degreesToRadians(ARC_TIP_DEG) * magnitude ** ARC_POWER;
    const side = Math.sign(s) || 1;
    const chord = ROOT_CHORD_M * Math.sqrt(1 - (1 - TIP_CHORD_FRACTION ** 2) * magnitude ** 2.4);
    const trailingEdge =
      -(1 - LEADING_EDGE_AHEAD) * ROOT_CHORD_M + TRAILING_EDGE_SWEEP_M * magnitude ** 3;
    return {
      cell,
      centre: [0, side * stationOut, CANOPY_TOP_M - stationDown],
      chord,
      leadingEdge: trailingEdge + chord,
      outward: [0, side * Math.sin(dihedral), Math.cos(dihedral)],
      s,
      tangent: [0, side * Math.cos(dihedral), -Math.sin(dihedral)],
    };
  });
  const interiors = stations.map((station) =>
    lerp(surfacePoint(station, 0.3, "upper"), surfacePoint(station, 0.3, "lower"), 0.5),
  );
  cachedWingLayout = { interiors, stations };
  return cachedWingLayout;
}

/** The shaded underside, as the pilot sees it with the sun behind the cloth:
 *  cell centres glow, while the ribs and the diagonal tapes that spread each
 *  line's pull into them show dark. */
function backlitShade(cell: number, u: number): number {
  const glow = 0.64 + 0.36 * cellShape(cell) ** 0.55;
  // One diagonal runs forward from each row of line attachments to mid-cell.
  const fromMid = Math.abs(cell - 0.5) * 2;
  const diagonal = Math.max(
    ...[ATTACHMENT_U.b, ATTACHMENT_U.c, ATTACHMENT_U.d].map((row) =>
      Math.max(0, 1 - Math.abs(u - (row - 0.14 * (1 - fromMid))) / 0.05),
    ),
  );
  return glow - 0.16 * diagonal * (u > INTAKE_U[1] ? 1 : 0);
}

// Columns run from the lower trailing edge forward around the nose and back
// along the upper surface.
const isUpperColumn = (column: number) => column >= CHORD_STATIONS;

let cachedCanopyGrid: GridPoint[][] | null = null;

function canopyGrid(): GridPoint[][] {
  cachedCanopyGrid ??= wingLayout().stations.map((station) => {
    const { cell, s } = station;
    const crease = 1 - 0.2 * (1 - cellShape(cell)) ** 4;
    const lower = LOWER_U.slice()
      .reverse()
      .map((u) => ({
        point: surfacePoint(station, u, "lower"),
        shade: inIntake(cell, u) ? 0.1 : u < INTAKE_U[0] ? crease : backlitShade(cell, u),
      }));
    const upper = LOWER_U.slice(1).map((_, k) => ({
      point: surfacePoint(station, upperU(s, k + 1), "upper"),
      shade: crease,
    }));
    return [...lower, ...upper];
  });
  return cachedCanopyGrid;
}

/** The side of the cloth the light falls on. Ripstop is translucent, so behind
 *  the intakes the lower surface is lit through the wing, from above. */
function canopyLitSide(grid: GridPoint[][]) {
  const { interiors, stations } = wingLayout();
  return (row: number, column: number): Vector => {
    const { outward } = stations[row];
    const upper = isUpperColumn(column);
    if (!upper && LOWER_U[CHORD_STATIONS - column] > INTAKE_U[1]) return outward;
    const away = normalize(subtract(grid[row][column].point, interiors[row]));
    return add(away, scale(outward, upper ? 0.5 : -0.5));
  };
}

function isAccent(row: number, column: number): boolean {
  const { stations } = wingLayout();
  const s = Math.abs(stations[row].s + stations[row + 1].s) / 2;
  if (s > TIP_PANEL_S) return true;
  if (isUpperColumn(column)) return column < CHORD_STATIONS + NOSE_BAND_STATIONS;
  const u = (LOWER_U[CHORD_STATIONS - column] + LOWER_U[CHORD_STATIONS - column - 1]) / 2;
  const inTab = s < (CENTRE_TAB_CELLS * 2) / CELLS && u > CENTRE_TAB_U[0] && u < CENTRE_TAB_U[1];
  return inTab || u < INTAKE_U[0];
}

/** The canopy in the pilot's colour: everything but the contrasting panels. */
export function canopyMesh(): GliderMesh {
  const mesh = meshBuilder();
  const grid = canopyGrid();
  mesh.grid(grid, canopyLitSide(grid), (row, column) => !isAccent(row, column));
  return mesh.build();
}

/** The contrasting panels, drawn in a fixed light colour: the nose band that
 *  sweeps back into the wingtips, the stabilos beyond them, and the tab under
 *  the middle of the wing that a pilot looks up to find its centre by. */
export function canopyAccentMesh(): GliderMesh {
  const { stations } = wingLayout();
  const mesh = meshBuilder();
  const grid = canopyGrid();
  mesh.grid(grid, canopyLitSide(grid), isAccent);
  for (const row of [0, grid.length - 1]) {
    const section = grid[row];
    const { centre, chord, leadingEdge, outward, tangent } = stations[row];
    const strip = LOWER_U.map((_, k) => [section[CHORD_STATIONS - k], section[CHORD_STATIONS + k]]);
    mesh.grid(strip, () => tangent);
    const away = normalize(add(tangent, scale(outward, 1.1)));
    const stabilo = (reach: number, forward: number, width: number): Section => ({
      centre: add([leadingEdge - chord * forward, centre[1], centre[2]], scale(away, reach)),
      height: 0.022,
      shade: 0.94,
      width: chord * width,
    });
    loft(mesh, [
      stabilo(-0.02, 0.5, 0.94),
      stabilo(0.12, 0.56, 0.8),
      stabilo(0.26, 0.68, 0.56),
      stabilo(0.36, 0.82, 0.3),
      stabilo(0.38, 0.86, 0),
    ]);
  }
  return mesh.build();
}

// --- Harness, cockpit, and pilot --------------------------------------------

type Section = {
  centre: Vector;
  height: number;
  /** One shade, or one per angle around the section (0 the +side, 90 up). */
  shade: Shade | ((angle: number) => Shade);
  width: number;
};

function loft(mesh: MeshBuilder, sections: Section[], around = 14) {
  const rows = sections.map((section, index) => {
    const next = sections[Math.min(index + 1, sections.length - 1)].centre;
    const previous = sections[Math.max(index - 1, 0)].centre;
    const along = normalize(subtract(next, previous));
    const reference: Vector = Math.abs(along[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
    const side = normalize(cross(reference, along));
    const up = normalize(cross(along, side));
    return Array.from({ length: around + 1 }, (_, k) => {
      const angle = (k / around) * Math.PI * 2;
      return {
        point: add(
          section.centre,
          add(
            scale(side, (Math.cos(angle) * section.width) / 2),
            scale(up, (Math.sin(angle) * section.height) / 2),
          ),
        ),
        shade:
          typeof section.shade === "function"
            ? section.shade((angle * 180) / Math.PI)
            : section.shade,
      };
    });
  });
  mesh.grid(rows, (row, column) => subtract(rows[row][column].point, sections[row].centre));
}

function limb(
  mesh: MeshBuilder,
  from: Vector,
  to: Vector,
  width: number,
  shade: Shade,
  height = width,
) {
  const section = (t: number, fraction: number): Section => ({
    centre: lerp(from, to, t),
    height: height * fraction,
    shade,
    width: width * fraction,
  });
  loft(mesh, [section(0, 0), section(0.02, 1), section(0.98, 1), section(1, 0)], 10);
}

/** A flat rectangle, crisp at its edges, facing `u` x `v`. */
function panel(mesh: MeshBuilder, centre: Vector, u: Vector, v: Vector, shade: Shade) {
  const corner = (a: number, b: number): GridPoint => ({
    point: add(centre, add(scale(u, a), scale(v, b))),
    shade,
  });
  const facing = cross(u, v);
  mesh.grid(
    [
      [corner(-1, -1), corner(-1, 1)],
      [corner(1, -1), corner(1, 1)],
    ],
    () => facing,
  );
}

/** A box about `centre` with half-extents `u`, `v`, `w`. */
function box(mesh: MeshBuilder, centre: Vector, axes: [Vector, Vector, Vector], shade: Shade) {
  const [u, v, w] = axes;
  for (const [a, b, normal] of [
    [u, v, w],
    [v, w, u],
    [w, u, v],
  ]) {
    panel(mesh, add(centre, normal), a, b, shade);
    panel(mesh, subtract(centre, normal), b, a, shade);
  }
}

/** A thin ring about `axis`, for pulleys and carabiners. */
function ring(
  mesh: MeshBuilder,
  centre: Vector,
  axis: Vector,
  radius: number,
  tube: number,
  shade: Shade = METAL,
) {
  const across = normalize(cross(axis, Math.abs(axis[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1]));
  const up = normalize(cross(across, axis));
  const steps = 14;
  const hubs = Array.from({ length: steps + 1 }, (_, i) => {
    const angle = (i / steps) * Math.PI * 2;
    return add(scale(across, Math.cos(angle)), scale(up, Math.sin(angle)));
  });
  const rows = hubs.map((spoke) =>
    Array.from({ length: 9 }, (_, k): GridPoint => {
      const angle = (k / 8) * Math.PI * 2;
      const point = add(
        scale(spoke, radius + Math.cos(angle) * tube),
        scale(axis, Math.sin(angle) * tube),
      );
      return { point: add(centre, point), shade };
    }),
  );
  mesh.grid(rows, (row, column) =>
    subtract(rows[row][column].point, add(centre, scale(hubs[row], radius))),
  );
}

function addPod(mesh: MeshBuilder) {
  // Hull sections nose-ward: x, z, width, height.
  const hull: [number, number, number, number][] = [
    [-0.58, 0.3, 0, 0],
    [-0.56, 0.3, 0.26, 0.22],
    [-0.46, 0.25, 0.44, 0.38],
    [-0.28, 0.16, 0.52, 0.44],
    [-0.05, 0.06, 0.5, 0.4],
    [0.2, 0, 0.44, 0.33],
    [0.5, -0.05, 0.36, 0.27],
    [0.8, -0.09, 0.28, 0.23],
    [1.04, -0.12, 0.21, 0.2],
    [1.18, -0.135, 0.14, 0.14],
    [1.245, -0.14, 0.06, 0.06],
    [1.26, -0.14, 0, 0],
  ];
  const hullShade = (angle: number): Shade => {
    const elevation = angle > 180 ? angle - 360 : angle;
    const fromSide = Math.min(Math.abs(elevation), Math.abs(180 - elevation));
    if (elevation < 0 && fromSide > 40) return 0.12;
    // A neoprene fairing along each flank.
    if (fromSide < 14) return [0.4, 0.44, 0.5];
    return 0.23;
  };
  loft(
    mesh,
    hull.map(([x, z, width, height]) => ({
      centre: [x, 0, z],
      height,
      shade: x > 1.1 ? 0.34 : hullShade,
      width,
    })),
    28,
  );
  for (const side of [-1, 1]) {
    // Thighs to knees, shins to boots, showing through the pod's cover.
    loft(mesh, [
      { centre: [0.02, side * 0.1, 0.17], height: 0, shade: 0.27, width: 0 },
      { centre: [0.08, side * 0.1, 0.17], height: 0.12, shade: 0.27, width: 0.13 },
      { centre: [0.44, side * 0.08, 0.06], height: 0.12, shade: 0.3, width: 0.13 },
      { centre: [0.8, side * 0.06, -0.01], height: 0.1, shade: 0.27, width: 0.1 },
      { centre: [1.06, side * 0.045, -0.055], height: 0.09, shade: 0.27, width: 0.08 },
      { centre: [1.12, side * 0.045, -0.07], height: 0, shade: 0.27, width: 0 },
    ]);
    const carabiner = mirrored(CARABINER, side);
    limb(mesh, [-0.14, side * 0.22, 0.16], [-0.09, side * 0.24, 0.41], 0.05, WEBBING, 0.03);
    limb(mesh, [-0.1, side * 0.225, 0.3], [0.04, side * 0.06, 0.31], 0.03, WEBBING, 0.02);
    ring(mesh, carabiner, [1, 0, 0], 0.028, 0.007);
  }
}

/** The flight deck: a padded case strapped over the thighs with a moving-map
 *  computer and a small vario, tipped back to face the pilot's eyes. */
function addFlightDeck(mesh: MeshBuilder) {
  const slope = degreesToRadians(34);
  const forward: Vector = [Math.cos(slope), 0, Math.sin(slope)];
  const facing: Vector = [-Math.sin(slope), 0, Math.cos(slope)];
  const left: Vector = [0, 1, 0];
  const centre: Vector = [0.45, 0, 0.255];
  // Deck coordinates: metres left, metres forward, metres proud of the case.
  const on = (y: number, f: number, rise: number): Vector =>
    add(centre, add(scale(left, y), add(scale(forward, f), scale(facing, rise))));
  const slab = ([y, f, rise]: Vector, [halfY, halfF, halfRise]: Vector, shade: Shade) =>
    box(
      mesh,
      on(y, f, rise),
      [scale(forward, halfF), scale(left, halfY), scale(facing, halfRise)],
      shade,
    );
  const mark = (y: number, f: number, rise: number, halfY: number, halfF: number, shade: Shade) =>
    panel(mesh, on(y, f, rise), scale(forward, halfF), scale(left, halfY), shade);

  // The case's fabric body, down to the pod.
  loft(mesh, [
    { centre: [0.33, 0, 0.13], height: 0, shade: 0.13, width: 0 },
    { centre: [0.34, 0, 0.13], height: 0.13, shade: 0.13, width: 0.27 },
    { centre: [0.46, 0, 0.15], height: 0.19, shade: 0.13, width: 0.28 },
    { centre: [0.57, 0, 0.17], height: 0.24, shade: 0.13, width: 0.24 },
    { centre: [0.62, 0, 0.12], height: 0, shade: 0.13, width: 0 },
  ]);
  slab([0, 0, 0], [0.155, 0.125, 0.012], 0.1);

  // A bright bezel standing proud of a recessed screen.
  const [screenY, screenF] = [-0.035, 0.005];
  const [halfY, halfF, rim] = [0.092, 0.062, 0.007];
  const bezel = 0.86;
  for (const end of [-1, 1]) {
    slab([screenY, screenF + end * halfF, 0.019], [halfY + rim, rim, 0.009], bezel);
    slab([screenY + end * halfY, screenF, 0.019], [rim, halfF, 0.009], bezel);
  }
  const glass = 0.0135;
  const ink = glass + 0.0012;
  mark(screenY, screenF, glass, halfY, halfF, [0.05, 0.11, 0.16]);
  mark(screenY - 0.03, screenF - 0.006, ink, 0.056, 0.05, [0.12, 0.3, 0.26]);
  mark(screenY - 0.044, screenF + 0.012, ink + 0.0008, 0.018, 0.026, [0.2, 0.42, 0.32]);
  for (const [y, f] of [
    [-0.052, -0.036],
    [-0.042, -0.022],
    [-0.03, -0.01],
    [-0.02, 0.004],
    [-0.014, 0.02],
  ]) {
    mark(screenY + y, screenF + f, ink + 0.0016, 0.0045, 0.0085, [1, 0.8, 0.2]);
  }
  for (const [f, width, shade] of [
    [0.042, 0.024, [0.94, 0.97, 1]],
    [0.022, 0.017, [0.62, 0.72, 0.82]],
    [-0.02, 0.024, [0.3, 0.95, 0.55]],
    [-0.042, 0.015, [0.62, 0.72, 0.82]],
  ] satisfies [number, number, Vector][]) {
    mark(screenY + 0.058, screenF + f, ink, width, 0.0065, shade);
  }

  slab([0.105, 0.03, 0.021], [0.026, 0.036, 0.009], 0.3);
  mark(0.105, 0.042, 0.0312, 0.019, 0.016, [0.66, 0.76, 0.7]);
  slab([0.105, -0.045, 0.017], [0.022, 0.018, 0.005], [0.86, 0.28, 0.2]);
}

const maillonAt = (row: "a" | "b" | "c", side: number): Vector => [
  MAILLON_X[row],
  side * MAILLON_Y_M,
  MAILLON_Z_M,
];

function addRisers(mesh: MeshBuilder) {
  for (const side of [-1, 1]) {
    const root = add(mirrored(CARABINER, side), [0, 0, 0.03]);
    const along = (row: "a" | "b" | "c", t: number) => lerp(root, maillonAt(row, side), t);
    for (const row of ["c", "b", "a"] as const) {
      const maillon = maillonAt(row, side);
      limb(mesh, root, maillon, 0.012, row === "a" ? RISER_ACCENT : WEBBING, 0.004);
      limb(mesh, subtract(maillon, [0, 0, 0.02]), add(maillon, [0, 0, 0.018]), 0.007, METAL);
    }
    // Pulling the C riser's grip draws B down with it through the bridge. Both
    // stay slim and outboard, clear of the pilot's view and its near plane.
    limb(mesh, along("b", 0.7), along("c", 0.66), 0.007, WEBBING, 0.004);
    const outboard: Vector = [0.004, side * 0.01, 0];
    limb(mesh, add(along("c", 0.77), outboard), add(along("c", 0.84), outboard), 0.006, 0.6);
    const pulley = mirrored(BRAKE_PULLEY, side);
    const hanger = along("c", 0.91);
    const rim = add(pulley, scale(normalize(subtract(hanger, pulley)), BRAKE_RING_M));
    limb(mesh, hanger, rim, 0.006, WEBBING, 0.004);
    ring(mesh, pulley, [1, 0, 0], BRAKE_RING_M, 0.003, CERAMIC);
    // The brake toggle: a webbing triangle on a stiff grip.
    const handle = mirrored(BRAKE_HANDLE, side);
    const knot = add(handle, [0, 0, TOGGLE_KNOT]);
    const grip = (x: number): Vector => add(handle, [x, side * 0.004, -0.045]);
    limb(mesh, knot, grip(-0.036), 0.009, HANDLE_ACCENT, 0.005);
    limb(mesh, knot, grip(0.036), 0.009, HANDLE_ACCENT, 0.005);
    limb(mesh, grip(-0.042), grip(0.042), 0.01, 0.34);
  }
}

/** Everything a pilot sees of their own rig from the seat: the pod and their
 *  legs in it, the flight deck, the risers, and the brake toggles. */
export function cockpitPodMesh(): GliderMesh {
  const mesh = meshBuilder();
  addPod(mesh);
  addFlightDeck(mesh);
  addRisers(mesh);
  return mesh.build();
}

/** The pilot from the waist up, reclined in the pod with a hand on each brake.
 *  Their helmet surrounds `PILOT_EYES`, so Pilot view leaves this mesh out. */
export function pilotBodyMesh(): GliderMesh {
  const mesh = meshBuilder();
  const jacket: Vector = [0.24, 0.33, 0.44];
  loft(
    mesh,
    [
      { centre: [-0.2, 0, 0.24], height: 0, shade: jacket, width: 0 },
      { centre: [-0.21, 0, 0.26], height: 0.24, shade: jacket, width: 0.36 },
      { centre: [-0.3, 0, 0.42], height: 0.25, shade: jacket, width: 0.4 },
      { centre: [-0.38, 0, 0.55], height: 0.22, shade: jacket, width: 0.44 },
      { centre: [-0.42, 0, 0.63], height: 0.15, shade: jacket, width: 0.26 },
      { centre: [-0.43, 0, 0.7], height: 0.11, shade: jacket, width: 0.12 },
      { centre: [-0.43, 0, 0.71], height: 0, shade: jacket, width: 0 },
    ],
    18,
  );
  // An aero helmet: blunt at the visor, drawn out into a tail behind.
  const shell = 0.98;
  const visor: Vector = [0.05, 0.07, 0.1];
  const helmet: [number, number, number, number][] = [
    [-0.25, 0.8, 0, 0],
    [-0.255, 0.8, 0.1, 0.12],
    [-0.28, 0.802, 0.18, 0.21],
    [-0.32, 0.805, 0.225, 0.26],
    [-0.37, 0.81, 0.245, 0.285],
    [-0.44, 0.815, 0.25, 0.29],
    [-0.52, 0.82, 0.22, 0.245],
    [-0.6, 0.83, 0.15, 0.16],
    [-0.68, 0.838, 0.07, 0.07],
    [-0.71, 0.84, 0, 0],
  ];
  loft(
    mesh,
    helmet.map(([x, z, width, height]) => ({
      centre: [x, 0, z],
      height,
      shade: (angle) => {
        const lift = Math.sin(degreesToRadians(angle)) * (height / 2) + z - 0.8;
        return x > -0.35 && lift > -0.05 && lift < 0.08 ? visor : shell;
      },
      width,
    })),
    28,
  );
  for (const side of [-1, 1]) {
    const shoulder: Vector = [-0.4, side * 0.2, 0.57];
    const elbow: Vector = [-0.22, side * 0.36, 0.68];
    const hand = add(mirrored(BRAKE_HANDLE, side), [0, 0, -0.045]);
    const wrist = lerp(elbow, hand, 0.8);
    limb(mesh, shoulder, elbow, 0.115, jacket);
    limb(mesh, elbow, wrist, 0.09, jacket);
    limb(mesh, wrist, add(hand, [0.03, 0, 0.01]), 0.085, 0.14);
  }
  return mesh.build();
}

// --- Suspension lines -------------------------------------------------------

/** Where a line meets the rib `out` ribs from the wing's centre. */
function attachment(side: number, out: number, u: number): Vector {
  return surfacePoint(
    wingLayout().stations[(CELLS / 2 + side * out) * CELL_STATIONS.length],
    u,
    "lower",
  );
}

function midpoint(points: Vector[]): Vector {
  return scale(
    points.reduce((sum, point) => add(sum, point)),
    1 / points.length,
  );
}

/** A 2.5-liner's line set, body frame. Three A and three B mains a side carry
 *  the span; two C mains hold the C and D rows of its inner two thirds, leaving
 *  the tip on A, B, and the stabilo. One brake main a side fans out to the outer
 *  two thirds of the trailing edge. */
export function suspensionLines(): SuspensionLine[] {
  const lines: SuspensionLine[] = [];
  for (const side of [-1, 1]) {
    /** Forks at `from` into a mid-line per branch, each forking again `fork` of
     *  the way from the riser to the cloth, where `from` is at `reached`. */
    const cascade = (
      from: Vector,
      reached: number,
      branches: { fork: number; tops: Vector[] }[],
      row: SuspensionLineRow,
    ) => {
      for (const { fork, tops } of branches) {
        const junction = lerp(from, midpoint(tops), (fork - reached) / (1 - reached));
        lines.push({ from, to: junction, row, stage: "mid" });
        for (const to of tops) lines.push({ from: junction, to, row, stage: "gallery" });
      }
    };
    const forkAt = ([centre, tip]: [number, number], ribs: number[]) =>
      centre + ((tip - centre) * (ribs[0] + ribs[ribs.length - 1])) / CELLS;

    const rig = (row: "a" | "b" | "c", rows: number[], groups: number[][][]) => {
      const from = maillonAt(row, side);
      for (const group of groups) {
        const branches = group.map((ribs) => ({
          fork: forkAt(MID_FORK, ribs),
          tops: ribs.flatMap((rib) => rows.map((u) => attachment(side, rib, u))),
        }));
        const fork = forkAt(MAIN_FORK, group.flat());
        const to = lerp(from, midpoint(branches.flatMap(({ tops }) => tops)), fork);
        lines.push({ from, to, row, stage: "main" });
        cascade(to, fork, branches, row);
      }
    };
    rig("a", [ATTACHMENT_U.a], [INNER_RIBS, MIDDLE_RIBS, OUTER_RIBS]);
    rig("b", [ATTACHMENT_U.b], [INNER_RIBS, MIDDLE_RIBS, OUTER_RIBS]);
    rig("c", [ATTACHMENT_U.c, ATTACHMENT_U.d], [INNER_RIBS, MIDDLE_RIBS]);

    const tabs = STABILO_TABS.map(([rib, u]) => attachment(side, rib, u));
    const stabiloFoot = maillonAt("b", side);
    const stabiloFork = lerp(stabiloFoot, midpoint(tabs), STABILO_FORK);
    lines.push({ from: stabiloFoot, to: stabiloFork, row: "stabilo", stage: "main" });
    for (const to of tabs) {
      lines.push({ from: stabiloFork, to, row: "stabilo", stage: "gallery" });
    }

    const pulley = mirrored(BRAKE_PULLEY, side);
    const knot = add(mirrored(BRAKE_HANDLE, side), [0, 0, TOGGLE_KNOT]);
    lines.push({ from: knot, to: pulley, row: "brake", stage: "main" });
    const fans = BRAKE_RIBS.map((ribs) => ({
      fork: BRAKE_FAN_FORK,
      tops: ribs.map((rib) => attachment(side, rib, ATTACHMENT_U.brake)),
    }));
    const brakeFork = lerp(pulley, midpoint(fans.flatMap(({ tops }) => tops)), BRAKE_FORK);
    // Barely loaded, the brake main bows aft in the airflow.
    let from = pulley;
    for (let segment = 1; segment <= BRAKE_BOW_SEGMENTS; segment += 1) {
      const t = segment / BRAKE_BOW_SEGMENTS;
      const to = add(lerp(pulley, brakeFork, t), [-BRAKE_BOW_M * 4 * t * (1 - t), 0, 0]);
      lines.push({ from, to, row: "brake", stage: "main" });
      from = to;
    }
    cascade(from, BRAKE_FORK, fans, "brake");
  }
  return lines;
}

/** The wing's outline, body frame, metres: leading edge across the span and trailing edge back. */
export function gliderSilhouette(): Vector[] {
  const { stations } = wingLayout();
  return [
    ...stations.map(({ centre, leadingEdge }): Vector => [leadingEdge, centre[1], centre[2]]),
    ...stations
      .map(({ centre, chord, leadingEdge }): Vector => [leadingEdge - chord, centre[1], centre[2]])
      .reverse(),
  ];
}
