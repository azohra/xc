// Replay trail palette: saturated hues that remain distinct against terrain,
// road networks, water, and airspace overlays. Slots assign by scene join order
// (slot 0 is the primary flight) and cycle past six pilots.
const pilotPalette = ["#e11d2e", "#1d4ed8", "#f97316", "#059669", "#9d174d", "#0f766e"] as const;

export const GHOST_TRACK_HEX = "#67e8f9";
export const GHOST_TRACK_RGB: [number, number, number] = [103, 232, 249];
export const GHOST_CANOPY_RGB: [number, number, number] = [165, 243, 252];
export const GHOST_TRAIL_RGBA: [number, number, number, number] = [103, 232, 249, 150];

export function pilotColorAt(slot: number): string {
  const size = pilotPalette.length;
  return pilotPalette[((slot % size) + size) % size];
}

// RGB tuple form of a 3- or 6-digit palette hex string.
export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  if (clean.length === 3) {
    return [
      Number.parseInt(clean[0] + clean[0], 16),
      Number.parseInt(clean[1] + clean[1], 16),
      Number.parseInt(clean[2] + clean[2], 16),
    ];
  }
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}
