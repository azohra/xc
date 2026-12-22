// A true-scale paraglider for the 3D replay, built from a real wing's
// dimensions rather than a model file, so every pilot flies the same honest
// shape in their own colour: a mid-range wing of 11.3 m flat span, 9.2 m
// projected, 48 cells, its canopy arcing about 7 m above the pilot, who is the
// track's GPS point.
//
// Body frame (deck.gl's mesh convention): +x forward, +y the pilot's left,
// +z up, metres. getOrientation's [pitch, yaw, roll] then turns it: yaw from
// east counterclockwise, roll lifting the left wing.

import { degreesToRadians } from "@azohra/meteo.core";
import { bankDeg, bodyToLocal, gliderOrientation, pitchDeg, type Vector } from "@azohra/xc.core";

export { bankDeg, bodyToLocal, gliderOrientation, pitchDeg, type Vector };

/** Indexed triangles with smooth normals. `shades` multiply the layer colour
 *  per vertex, so one mesh carries its own light and dark panels. */
export type GliderMesh = {
  indices: Uint32Array;
  normals: Float32Array;
  positions: Float32Array;
  shades: Float32Array;
};

const FLAT_HALF_SPAN_M = 5.65;
const ROOT_CHORD_M = 2.7;
const TIP_CHORD_FRACTION = 0.17;
const ARC_POWER = 1.6;
const ARC_TIP_DEG = 75;
const CANOPY_TOP_M = 7.25;
const LEADING_EDGE_AHEAD = 0.3;
const TRAILING_EDGE_CURVE_M = 0.3;
const THICKNESS = 0.16;
const CAMBER = 0.03;
const CELLS = 48;
const STATIONS_PER_CELL = 4;
const CHORD_STATIONS = 18;
const UPPER_BALLOON = 0.022;
const LOWER_BALLOON = 0.009;
const NOSE_BAND = 0.1;
const TIP_PANEL = 0.9;
const CARABINER: Vector = [-0.22, 0.22, 0.42];
const RISER_OFFSET_M = 0.26;
const RISER_TOP_M = 0.95;
const BRAKE_HANDLE: Vector = [-0.2, 0.3, 0.92];
const CASCADE_HEIGHT = 0.6;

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

type GridPoint = { point: Vector; shade: number };
type MeshBuilder = ReturnType<typeof meshBuilder>;

function meshBuilder() {
  const positions: number[] = [];
  const normals: number[] = [];
  const shades: number[] = [];
  const indices: number[] = [];
  return {
    grid(
      rows: GridPoint[][],
      outward: (row: number, column: number) => Vector,
      include: (row: number, column: number) => boolean = () => true,
    ) {
      const base = positions.length / 3;
      const columns = rows[0].length;
      const sums: Vector[] = rows.flatMap((row) => row.map((): Vector => [0, 0, 0]));
      const at = (row: number, column: number) => row * columns + column;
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
            indices.push(
              base + at(row, column),
              base + at(row + 1, column),
              base + at(row + 1, column + 1),
              base + at(row, column),
              base + at(row + 1, column + 1),
              base + at(row, column + 1),
            );
          }
        }
      }
      rows.forEach((row, r) =>
        row.forEach(({ point, shade }, k) => {
          let normal = normalize(sums[at(r, k)]);
          if (dot(normal, outward(r, k)) < 0) normal = scale(normal, -1);
          positions.push(...point);
          normals.push(...normal);
          shades.push(shade, shade, shade);
        }),
      );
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

const ARC_SAMPLES = 512;
const SPAN_STATIONS = CELLS * STATIONS_PER_CELL;
const CHORD_U = Array.from(
  { length: CHORD_STATIONS + 1 },
  (_, k) => (1 - Math.cos((Math.PI * k) / CHORD_STATIONS)) / 2,
);

type SpanStation = {
  centre: Vector;
  chord: number;
  leadingEdge: number;
  outward: Vector;
  s: number;
  tangent: Vector;
};

function cellShape(s: number): number {
  return Math.abs(Math.sin(((s + 1) / 2) * CELLS * Math.PI));
}

function surfacePoint(station: SpanStation, u: number, side: "upper" | "lower"): Vector {
  const { centre, chord, leadingEdge, outward, s } = station;
  const balloon = Math.sin(Math.PI * u) ** 0.7 * cellShape(s) * chord;
  const offset =
    CAMBER * chord * 4 * u * (1 - u) +
    (side === "upper"
      ? halfThickness(u) * chord + UPPER_BALLOON * balloon
      : -0.55 * halfThickness(u) * chord - LOWER_BALLOON * balloon);
  return [
    leadingEdge - u * chord,
    centre[1] + outward[1] * offset,
    centre[2] + outward[2] * offset,
  ];
}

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
    const s = (i / SPAN_STATIONS) * 2 - 1;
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
      -(1 - LEADING_EDGE_AHEAD) * ROOT_CHORD_M + TRAILING_EDGE_CURVE_M * magnitude ** 3;
    return {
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

const isUpperColumn = (column: number) => column >= CHORD_STATIONS;
const columnU = (column: number) => CHORD_U[Math.abs(column - CHORD_STATIONS)];

function canopyGrid(): GridPoint[][] {
  return wingLayout().stations.map((station) => {
    const cell = cellShape(station.s);
    const crease = 1 - 0.16 * (1 - cell) ** 6;
    const lower = CHORD_U.slice()
      .reverse()
      .map((u) => ({
        point: surfacePoint(station, u, "lower"),
        shade: u < 0.05 && cell > 0.35 ? 0.28 : 0.68,
      }));
    const upper = CHORD_U.slice(1).map((u) => ({
      point: surfacePoint(station, u, "upper"),
      shade: crease,
    }));
    return [...lower, ...upper];
  });
}

function canopyOutward(grid: GridPoint[][]) {
  const { interiors, stations } = wingLayout();
  return (row: number, column: number): Vector => {
    const station = stations[row];
    const away = normalize(subtract(grid[row][column].point, interiors[row]));
    return add(away, scale(station.outward, isUpperColumn(column) ? 0.5 : -0.5));
  };
}

function isAccent(row: number, column: number): boolean {
  const { stations } = wingLayout();
  const s = (Math.abs(stations[row].s) + Math.abs(stations[row + 1].s)) / 2;
  if (s > TIP_PANEL) return true;
  return isUpperColumn(column) && columnU(column + 1) <= NOSE_BAND;
}

/** The canopy in the pilot's colour: everything but the contrasting panels. */
export function canopyMesh(): GliderMesh {
  const mesh = meshBuilder();
  const grid = canopyGrid();
  mesh.grid(grid, canopyOutward(grid), (row, column) => !isAccent(row, column));
  return mesh.build();
}

/** The contrasting panels, drawn in a fixed light colour: the upper nose band
 *  and the wingtips, closed off between their surfaces. */
export function canopyAccentMesh(): GliderMesh {
  const { stations } = wingLayout();
  const mesh = meshBuilder();
  const grid = canopyGrid();
  mesh.grid(grid, canopyOutward(grid), isAccent);
  for (const row of [0, grid.length - 1]) {
    const section = grid[row];
    const outward = scale(stations[row].tangent, 1);
    const strip = CHORD_U.map((_, k) => [section[CHORD_STATIONS - k], section[CHORD_STATIONS + k]]);
    mesh.grid(strip, () => outward);
  }
  return mesh.build();
}

type Section = { centre: Vector; height: number; shade: number; width: number };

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
        shade: section.shade,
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
  shade: number,
  height = width,
) {
  const section = (t: number, fraction: number): Section => ({
    centre: lerp(from, to, t),
    height: height * fraction,
    shade,
    width: width * fraction,
  });
  loft(mesh, [section(0, 0), section(0.02, 1), section(0.98, 1), section(1, 0)], 8);
}

function addRisers(mesh: MeshBuilder) {
  for (const side of [-1, 1]) {
    const carabiner: Vector = [CARABINER[0], side * CARABINER[1], CARABINER[2]];
    limb(mesh, carabiner, [-0.1, side * RISER_OFFSET_M, RISER_TOP_M], 0.03, 0.2, 0.05);
    limb(mesh, carabiner, [-0.22, side * RISER_OFFSET_M, RISER_TOP_M], 0.03, 0.14, 0.05);
  }
}

/** The pilot, reclined in a pod harness, hands on the brakes beside the rear
 *  risers, with the risers running up to the lines. */
export function pilotMesh(): GliderMesh {
  const mesh = meshBuilder();
  const pod: [number, number, number, number][] = [
    [-0.52, 0.34, 0, 0],
    [-0.5, 0.33, 0.3, 0.26],
    [-0.4, 0.26, 0.48, 0.4],
    [-0.15, 0.1, 0.5, 0.42],
    [0.15, -0.02, 0.44, 0.36],
    [0.55, -0.12, 0.34, 0.28],
    [0.95, -0.17, 0.22, 0.2],
    [1.18, -0.18, 0.08, 0.08],
    [1.22, -0.18, 0, 0],
  ];
  loft(
    mesh,
    pod.map(([x, z, width, height]) => ({ centre: [x, 0, z], height, shade: 0.24, width })),
  );
  loft(mesh, [
    { centre: [-0.28, 0, 0.3], height: 0, shade: 0.34, width: 0 },
    { centre: [-0.3, 0, 0.32], height: 0.24, shade: 0.34, width: 0.38 },
    { centre: [-0.36, 0, 0.5], height: 0.22, shade: 0.34, width: 0.42 },
    { centre: [-0.38, 0, 0.55], height: 0, shade: 0.34, width: 0 },
  ]);
  loft(
    mesh,
    Array.from({ length: 9 }, (_, k) => {
      const angle = (k / 8) * Math.PI;
      const diameter = 0.28 * Math.sin(angle);
      return {
        centre: [-0.4, 0, 0.72 - 0.14 * Math.cos(angle)],
        height: diameter,
        shade: 0.96,
        width: diameter,
      };
    }),
  );
  for (const side of [-1, 1]) {
    const shoulder: Vector = [-0.36, side * 0.2, 0.52];
    const elbow: Vector = [-0.34, side * 0.36, 0.7];
    const hand: Vector = [BRAKE_HANDLE[0], side * BRAKE_HANDLE[1], BRAKE_HANDLE[2]];
    limb(mesh, shoulder, elbow, 0.1, 0.34);
    limb(mesh, elbow, hand, 0.085, 0.34);
  }
  addRisers(mesh);
  return mesh.build();
}

function attachment(rib: number, u: number): Vector {
  return surfacePoint(wingLayout().stations[rib * STATIONS_PER_CELL], u, "lower");
}

/** The line set, body frame, as segments from each riser through cascades to the ribs. */
export function suspensionLines(): [Vector, Vector][] {
  const lines: [Vector, Vector][] = [];
  const cascade = (from: Vector, attachments: Vector[], fraction: number) => {
    const mean = scale(
      attachments.reduce((sum, point) => add(sum, point), [0, 0, 0]),
      1 / attachments.length,
    );
    const junction = lerp(from, mean, fraction);
    lines.push([from, junction]);
    for (const point of attachments) lines.push([junction, point]);
  };
  for (const side of [-1, 1]) {
    const ribs = Array.from({ length: CELLS / 4 }, (_, k) => CELLS / 2 + side * (2 * k + 1));
    for (const [riserX, u] of [
      [-0.1, 0.08],
      [-0.16, 0.32],
      [-0.22, 0.58],
    ]) {
      const riser: Vector = [riserX, side * RISER_OFFSET_M, RISER_TOP_M];
      for (let start = 0; start < ribs.length; start += 3) {
        cascade(
          riser,
          ribs.slice(start, start + 3).map((rib) => attachment(rib, u)),
          CASCADE_HEIGHT,
        );
      }
    }
    const hand: Vector = [BRAKE_HANDLE[0], side * BRAKE_HANDLE[1], BRAKE_HANDLE[2]];
    cascade(
      hand,
      ribs.slice(ribs.length / 2).map((rib) => attachment(rib, 0.98)),
      CASCADE_HEIGHT,
    );
  }
  return lines;
}

/** The risers and suspension lines as thin tubes, for cockpit (FPV) view. */
export function lineMesh(): GliderMesh {
  const mesh = meshBuilder();
  addRisers(mesh);
  for (const [from, to] of suspensionLines()) limb(mesh, from, to, 0.006, 0.2);
  return mesh.build();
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
