import { describe, expect, it } from "vitest";
import {
  formatCupLatitude,
  formatCupLongitude,
  generateCup,
  generateXctsk,
  type InstrumentTask,
} from "../src/export-instruments.js";

const SAMPLE_TASK: InstrumentTask = {
  name: "Fairmount 400km Record Corridor",
  turnpoints: [
    {
      name: "Fairmount NS Launch",
      code: "FAIRMT",
      description: "Fairmount NS Tow Road",
      latitude: 51.47,
      longitude: -109.42,
      elevationM: 685,
      radiusM: 400,
      type: "TAKEOFF",
    },
    {
      name: "Kindersley SSS",
      code: "KINDER",
      latitude: 51.4667,
      longitude: -109.15,
      elevationM: 680,
      radiusM: 400,
      type: "SSS",
    },
    {
      name: "Outlook Bridge",
      code: "OUTLOK",
      latitude: 51.4917,
      longitude: -107.05,
      elevationM: 540,
      radiusM: 400,
      type: "TURNPOINT",
    },
    {
      name: "Melville Goal",
      code: "MELVLL",
      latitude: 50.93,
      longitude: -102.805,
      elevationM: 552,
      radiusM: 400,
      type: "GOAL",
    },
  ],
  sss: {
    type: "RACE",
    direction: "EXIT",
    timeGates: ["16:30:00Z"],
  },
  goal: {
    type: "CYLINDER",
    deadline: "03:30:00Z",
  },
};

describe("instrument task export generators", () => {
  it("generates spec-compliant XCTrack .xctsk JSON", () => {
    const raw = generateXctsk(SAMPLE_TASK);
    const parsed = JSON.parse(raw) as {
      taskType: string;
      version: number;
      earthModel: string;
      turnpoints: Array<{
        radius: number;
        type: string;
        waypoint: { name: string; lat: number; lon: number; altSmoothed: number };
      }>;
      sss: { type: string; direction: string; timeGates: string[] };
      goal: { type: string; deadline: string };
    };

    expect(parsed.taskType).toBe("CLASSIC");
    expect(parsed.version).toBe(1);
    expect(parsed.earthModel).toBe("WGS84");
    expect(parsed.turnpoints).toHaveLength(4);
    expect(parsed.turnpoints.map((t) => t.type)).toEqual(["TAKEOFF", "SSS", "TURNPOINT", "GOAL"]);
    expect(parsed.turnpoints[0].radius).toBe(400);
    expect(parsed.turnpoints[0].waypoint.lat).toBe(51.47);
    expect(parsed.turnpoints[0].waypoint.lon).toBe(-109.42);
    expect(parsed.turnpoints[0].waypoint.altSmoothed).toBe(685);
    expect(parsed.sss.timeGates).toEqual(["16:30:00Z"]);
    expect(parsed.goal.type).toBe("CYLINDER");
  });

  it("generates spec-compliant SeeYou .cup CSV with exact DDMM.MMMN / DDDMM.MMMW coordinates and task block", () => {
    expect(formatCupLatitude(51.47)).toBe("5128.200N");
    expect(formatCupLongitude(-109.42)).toBe("10925.200W");
    expect(formatCupLatitude(50.3)).toBe("5018.000N");
    expect(formatCupLongitude(-122.8)).toBe("12248.000W");
    // Carry edge case: 50.999999 deg -> 51°00.000'N, never 50°60.000'N
    expect(formatCupLatitude(50.999999)).toBe("5100.000N");
    expect(formatCupLongitude(-109.999999)).toBe("11000.000W");

    const cup = generateCup(SAMPLE_TASK);
    const lines = cup.trim().split("\n");
    expect(lines[0]).toBe("name,code,country,lat,lon,elev,style,rwdir,rwlen,freq,desc");
    expect(lines[1]).toContain('"Fairmount NS Launch","FAIRMT",CA,5128.200N,10925.200W,685.0m,1');
    expect(cup).toContain("-----Related Tasks-----");
    expect(cup).toContain('"Fairmount 400km Record Corridor"');
    expect(cup).toContain("ObsZone=0,Style=2,R1=400m");
    expect(cup).toContain("ObsZone=3,Style=3,R1=400m");
  });
});
