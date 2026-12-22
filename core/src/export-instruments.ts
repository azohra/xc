import type { InstrumentTask, InstrumentTurnpoint, InstrumentTurnpointType } from "./types.js";

export type { InstrumentTask, InstrumentTurnpoint, InstrumentTurnpointType };

export const DEFAULT_OBSERVATION_RADIUS_M = 400;

function inferTurnpointType(index: number, total: number): InstrumentTurnpointType {
  if (index === 0) return total >= 3 ? "TAKEOFF" : "SSS";
  if (index === 1 && total >= 4) return "SSS";
  if (index === total - 1) return "GOAL";
  return "TURNPOINT";
}

/** Generates a valid XCTrack `.xctsk` JSON task definition (`taskType: "CLASSIC"`,
 *  `version: 1`, `earthModel: "WGS84"`). */
export function generateXctsk(task: InstrumentTask): string {
  if (task.turnpoints.length === 0) {
    throw new Error("Instrument task requires at least one turnpoint");
  }
  const total = task.turnpoints.length;
  const turnpoints = task.turnpoints.map((tp, index) => {
    const type = tp.type ?? inferTurnpointType(index, total);
    return {
      radius: Math.round(tp.radiusM ?? DEFAULT_OBSERVATION_RADIUS_M),
      waypoint: {
        name: tp.name,
        description: tp.description ?? tp.name,
        lat: Number(tp.latitude.toFixed(6)),
        lon: Number(tp.longitude.toFixed(6)),
        altSmoothed: Math.round(tp.elevationM ?? 0),
      },
      type,
    };
  });

  const payload = {
    taskType: "CLASSIC" as const,
    version: 1 as const,
    earthModel: "WGS84" as const,
    turnpoints,
    sss: {
      type: task.sss?.type ?? "RACE",
      direction: task.sss?.direction ?? "EXIT",
      timeGates: task.sss?.timeGates ?? ["11:00:00Z"],
    },
    goal: {
      type: task.goal?.type ?? "CYLINDER",
      deadline: task.goal?.deadline ?? "23:00:00Z",
    },
  };

  return `${JSON.stringify(payload, null, 2)}\n`;
}

/** Formats latitude in SeeYou `.cup` DDMM.MMMN/S convention using integer arithmetic
 *  so carry across 60.000' is exact. */
export function formatCupLatitude(latitude: number): string {
  const hemisphere = latitude >= 0 ? "N" : "S";
  const totalThousandths = Math.round(Math.abs(latitude) * 60_000);
  const degrees = Math.floor(totalThousandths / 60_000);
  const rem = totalThousandths % 60_000;
  const wholeMin = Math.floor(rem / 1000);
  const fracMin = rem % 1000;
  return `${String(degrees).padStart(2, "0")}${String(wholeMin).padStart(2, "0")}.${String(fracMin).padStart(3, "0")}${hemisphere}`;
}

/** Formats longitude in SeeYou `.cup` DDDMM.MMME/W convention using integer arithmetic
 *  so carry across 60.000' is exact. */
export function formatCupLongitude(longitude: number): string {
  const hemisphere = longitude >= 0 ? "E" : "W";
  const totalThousandths = Math.round(Math.abs(longitude) * 60_000);
  const degrees = Math.floor(totalThousandths / 60_000);
  const rem = totalThousandths % 60_000;
  const wholeMin = Math.floor(rem / 1000);
  const fracMin = rem % 1000;
  return `${String(degrees).padStart(3, "0")}${String(wholeMin).padStart(2, "0")}.${String(fracMin).padStart(3, "0")}${hemisphere}`;
}

function escapeCupField(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function defaultCupCode(name: string, index: number): string {
  const cleaned = name
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase()
    .slice(0, 6);
  return cleaned.length > 0 ? cleaned : `TP${String(index + 1).padStart(2, "0")}`;
}

/** Generates a valid SeeYou `.cup` waypoint and `-----Related Tasks-----` file. */
export function generateCup(task: InstrumentTask): string {
  if (task.turnpoints.length === 0) {
    throw new Error("Instrument task requires at least one turnpoint");
  }
  const country = (task.country ?? "CA").slice(0, 2).toUpperCase();
  const lines: string[] = ["name,code,country,lat,lon,elev,style,rwdir,rwlen,freq,desc"];

  const seenNames = new Set<string>();
  const waypointNames: string[] = [];

  task.turnpoints.forEach((tp, index) => {
    waypointNames.push(tp.name);
    if (seenNames.has(tp.name)) return;
    seenNames.add(tp.name);
    const code = tp.code ?? defaultCupCode(tp.name, index);
    const lat = formatCupLatitude(tp.latitude);
    const lon = formatCupLongitude(tp.longitude);
    const elev = `${(tp.elevationM ?? 0).toFixed(1)}m`;
    const desc = tp.description ?? tp.name;
    lines.push(
      [
        escapeCupField(tp.name),
        escapeCupField(code),
        country,
        lat,
        lon,
        elev,
        "1",
        "",
        "",
        "",
        escapeCupField(desc),
      ].join(","),
    );
  });

  lines.push("-----Related Tasks-----");
  const taskName = task.name ?? "XC Task";
  // SeeYou task line: description, takeoff, TP1..TPn, landing
  const takeoff = waypointNames[0];
  const landing = waypointNames[waypointNames.length - 1];
  const taskRow = [escapeCupField(taskName), escapeCupField(takeoff)];
  for (const wp of waypointNames) taskRow.push(escapeCupField(wp));
  taskRow.push(escapeCupField(landing));
  lines.push(taskRow.join(","));

  const startGate = task.sss?.timeGates?.[0]?.replace(/Z$/i, "") ?? "11:00:00";
  lines.push(`Options,NoStart=${startGate},TaskTime=00:00:00,WpDis=False,NearDis=0.4km`);

  task.turnpoints.forEach((tp, index) => {
    const radiusM = Math.round(tp.radiusM ?? DEFAULT_OBSERVATION_RADIUS_M);
    const style = index === 0 ? 2 : index === task.turnpoints.length - 1 ? 3 : 1;
    lines.push(`ObsZone=${index},Style=${style},R1=${radiusM}m,A1=180,Line=0`);
  });

  return `${lines.join("\n")}\n`;
}
