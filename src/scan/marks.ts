// The marks printed around a blueprint that tell species apart: its built-in energy and its initiative
// arrows. Places are in board units, measured on the Eridani and Terran board scans.
import type { ShipType } from '../data/types';
import { OUTER } from './align';
import { arrows, arrowsMiddle, BADGE, findMark, SHIELD, type Drawing } from './find';
import { cutOut, type Board, type Homography, type Rgba } from './geometry';

export interface Marks {
  /** The species the strip above the blueprint names, when it could be read (strip.ts). It outweighs the rest. */
  named?: string | null;
  /** Whether a built-in energy badge is printed; null = can't tell. */
  energy: boolean | null;
  /** Whether Rho Indi's built-in shield is printed in the badge's place. Its absence isn't told: a tile may cover it. */
  shield: boolean;
  /** Initiative arrows; null = can't tell. */
  initiative: number | null;
}

const PX = 60;
/** The badge's middle. Starbases all have one, so it tells nothing there; Orbitals have no scan. */
const ENERGY_AT: Partial<Record<ShipType, [number, number]>> = { interceptor: [0.5, 0.56], cruiser: [1.5, 2.24], dreadnought: [2, 2.24] };
const MOST = 5;
/** On board scans and real photos, outlines that were right scored 0.78 or more, wrong ones 0.69 or less. */
const ON_FRAME = 0.74;

function grey(photo: Rgba, h: Homography, x: number, y: number, w: number, hgt: number) {
  const W = Math.round(w * PX), H = Math.round(hgt * PX), { data } = cutOut(photo, h, x, y, w, hgt, W, H);
  return { W, H, v: Float32Array.from({ length: W * H }, (_, i) => 0.3 * data[i * 4] + 0.59 * data[i * 4 + 1] + 0.11 * data[i * 4 + 2]) };
}
const at = (v: Float32Array, q: number) => Float32Array.from(v).sort()[Math.min(v.length - 1, Math.floor(v.length * q))];

/** Whether the board shows on both sides of the badge's place. If not, a tile hangs over it, or over where it would be. */
export function flanks(photo: Rgba, h: Homography, board: Board, [x, y]: [number, number]): number {
  const all = grey(photo, h, 0, 0, board.w, board.h).v, white = at(all, 0.97);
  const sides = [-0.38, 0.26].map((dx) => at(grey(photo, h, x + dx, y - 0.1, 0.12, 0.2).v, 0.4)), dark = Math.min(...sides);
  return (Math.max(...sides) - dark) / Math.max(20, white - dark);
}

/** How bright the print in the badge's place is, against the board's print (1) and its background (0). */
export function badgeShare(photo: Rgba, h: Homography, board: Board, [x, y]: [number, number]): number {
  const all = grey(photo, h, 0, 0, board.w, board.h).v, spot = grey(photo, h, x - 0.2, y - 0.13, 0.4, 0.26).v;
  const dark = at(spot, 0.1), white = at(all, 0.97);
  return (at(spot, 0.93) - dark) / Math.max(20, white - dark);
}

/** How much of the board's outermost line lies where the outline says, 0 to 1. */
export function onFrame(photo: Rgba, h: Homography, board: Board): number {
  const P = 0.25, w = board.w + 2 * P, p = grey(photo, h, -P, -P, w, board.h + 2 * P), N = 12;
  const px = (x: number, y: number) => p.v[Math.max(0, Math.min(p.H - 1, Math.round((y + P) * PX - 0.5))) * p.W + Math.max(0, Math.min(p.W - 1, Math.round((x + P) * PX - 0.5)))];
  const has = (x: number, y: number) => board.slots.some((s) => x > s.x && x < s.x + 1 && y > s.y && y < s.y + 1);
  const print = at(p.v, 0.97) - at(p.v, 0.1);
  let hits = 0, all = 0;
  for (const s of board.slots)
    for (const [ex, ey, dx, dy] of [[0, 0, 0, -1], [0, 1, 0, 1], [0, 0, -1, 0], [1, 0, 1, 0]])
      for (let i = 0; i < N; i++) {
        const t = (i + 0.5) / N, x = s.x + ex + (dx ? 0 : t), y = s.y + ey + (dy ? 0 : t);
        if (has(x + dx * 0.1, y + dy * 0.1)) continue;
        const out = (d: number) => px(x + dx * d, y + dy * d);
        const line = Math.max(out(OUTER - 0.017), out(OUTER), out(OUTER + 0.017));
        all++;
        hits += +(line - out(OUTER + 0.075) > 0.25 * print);
      }
  return hits / all;
}

/** The badge scored 0.56 or more on real photos that have one, crooked tiles and all, and at most 0.49 on others. */
const BADGE_FITS = 0.56;
/** The shield scored 0.76 or more on the photo that has it and at most 0.46 on 17 others. */
const SHIELD_FITS = 0.62;
/** With outlines held up to 0.1 slot off on 13 real photos, these never gave a wrong number and gave the right one in 64 of 78; without arrows none got over 0.64. */
const ARROWS_FIT = 0.77, ARROWS_LEAD = 0.035, NO_ARROWS = 0.66;

/**
 * `outlines`: ways the blueprint may lie, as tiles can pull a lined-up outline off. Marks count as seen
 * by whichever shows them best; that they are missing is only believed when an outline is right on.
 */
export function readMarks(photo: Rgba, outlines: Homography[], board: Board, shipType: ShipType): Marks {
  const spot = ENERGY_AT[shipType], right = Math.max(...board.slots.filter((s) => s.y === 0).map((s) => s.x)) + 1;
  const best = (at: [number, number], d: Drawing) => Math.max(...outlines.map((h) => findMark(photo, h, at, d).fit)), exact = outlines.find((h) => onFrame(photo, h, board) >= ON_FRAME);
  let energy: boolean | null = null;
  const shield = !!spot && best(spot, SHIELD) >= SHIELD_FITS;
  if (shield) energy = false;
  else if (spot) {
    if (best(spot, BADGE) >= BADGE_FITS) energy = true;
    else if (exact && flanks(photo, exact, board, spot) <= 0.25 && badgeShare(photo, exact, board, spot) < 0.3) energy = false;
  }
  // The counts are compared within the outline that shows one best: another outline can favour another count.
  const ranked = outlines
    .map((h) => Array.from({ length: MOST }, (_, i) => [findMark(photo, h, [right + 0.18, arrowsMiddle(i + 1)], arrows(i + 1)).fit, i + 1]).sort((a, b) => b[0] - a[0]))
    .sort((a, b) => b[0][0] - a[0][0])[0];
  const initiative = ranked[0][0] >= ARROWS_FIT && ranked[0][0] - ranked[1][0] >= ARROWS_LEAD ? ranked[0][1] : ranked[0][0] < NO_ARROWS && exact ? 0 : null;
  return { energy, shield, initiative };
}
