// Fleet colours: each species in the colour of its miniatures (expansion species as pictured in their
// rulebooks), neutrals in grey with a teal glow; and how two fleets are kept apart when theirs are close.

export type RGB = [number, number, number];
export interface Look {
  /** Hull. */
  color: string;
  /** Engines, and the fleet's text and odds. */
  glow: string;
  /** Its side of the nebula. */
  tint: RGB;
}

export const NEUTRAL_LOOK: Look = { color: '#8a8f99', glow: '#9dffe0', tint: [70, 170, 150] };
export const SPECIES_LOOKS: Record<string, Look> = {
  terran: { color: '#3d8be0', glow: '#8fd0ff', tint: [40, 110, 220] },
  eridani: { color: '#c2362c', glow: '#ff8f80', tint: [210, 50, 40] },
  hydran: { color: '#2f6fd6', glow: '#7fb8ff', tint: [30, 90, 220] },
  planta: { color: '#4f9e3c', glow: '#a6f08a', tint: [60, 170, 50] },
  draco: { color: '#d9cf8e', glow: '#fff3b0', tint: [170, 160, 90] },
  mechanema: { color: '#dfe4ea', glow: '#ffffff', tint: [130, 145, 170] },
  // Black in the game: dark steel here, or it would vanish against space.
  orion: { color: '#595552', glow: '#b9bfcc', tint: [66, 70, 84] },
  exiles: { color: '#918b82', glow: '#d8d3ca', tint: [110, 104, 96] },
  rho_indi: { color: '#e09a2b', glow: '#ffc861', tint: [210, 130, 30] },
  magellan: { color: '#b63fb0', glow: '#ff9bf4', tint: [180, 50, 180] },
  lyra: { color: '#e8702a', glow: '#ffa66b', tint: [225, 95, 30] },
};
/** Terrans come in every colour: red is their second one here. */
const TERRAN_RED: Look = { color: '#c9553f', glow: '#ffb27a', tint: [220, 80, 50] };

const rgb = (hex: string): RGB => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as RGB;
const mix = (hex: string, to: number, t: number) =>
  '#' + rgb(hex).map((v) => Math.round(v + (to - v) * t).toString(16).padStart(2, '0')).join('');

/** Perceived difference between two colours (CIE76): under ~10 is hard to tell, over ~50 is obvious. */
export function difference(a: string, b: string): number {
  const lab = (hex: string) => {
    const [r, g, bl] = rgb(hex).map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const x = f((0.4124 * r + 0.3576 * g + 0.1805 * bl) / 0.9505), y = f(0.2126 * r + 0.7152 * g + 0.0722 * bl), z = f((0.0193 * r + 0.1192 * g + 0.9505 * bl) / 1.089);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  };
  const p = lab(a), q = lab(b);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/** Hulls closer than this look like one fleet. */
export const TOO_CLOSE = 25;

/** `null`: neutral ships. The lower fleet keeps its colour; Terrans, then the upper fleet, give way. */
export function fleetLooks(attacker: string, defender: string | null): { attacker: Look; defender: Look } {
  let a = SPECIES_LOOKS[attacker] ?? SPECIES_LOOKS.terran;
  let d = defender === null ? NEUTRAL_LOOK : (SPECIES_LOOKS[defender] ?? SPECIES_LOOKS.terran);
  const clash = () => difference(a.color, d.color) < TOO_CLOSE;
  if (clash()) {
    if (defender === 'terran') d = TERRAN_RED;
    else if (attacker === 'terran') a = TERRAN_RED;
  }
  if (clash()) {
    // A lighter shade; a darker one where the hull is too pale for that to show.
    const light: Look = { ...d, color: mix(d.color, 255, 0.55), glow: mix(d.glow, 255, 0.55) };
    const dark: Look = { ...d, color: mix(d.color, 0, 0.55), glow: mix(d.glow, 0, 0.3) };
    d = difference(a.color, light.color) >= TOO_CLOSE ? light : dark;
  }
  return { attacker: a, defender: d };
}
