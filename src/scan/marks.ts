// The marks printed around a blueprint that tell species apart: its built-in energy and its initiative
// arrows. Places are in board units, measured on the Eridani and Terran board scans.
import type { ShipType } from '../data/types';
import { OUTER } from './align';
import { cutOut, type Board, type Homography, type Rgba } from './geometry';

export interface Marks {
  /** Whether a built-in energy badge is printed; null = can't tell. */
  energy: boolean | null;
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

/** n arrows in a column, white on black, as printed: tips up, notched below. */
const isArrow = (x: number, y: number, n: number) => {
  const k = Math.floor((y - 0.058) / 0.121), t = y - 0.058 - k * 0.121;
  if (k < 0 || k >= n || t > 0.104) return false;
  const half = (t / 0.104) * 0.07;
  return Math.abs(x) <= half && !(t > 0.075 && Math.abs(x) < ((t - 0.075) / 0.029) * 0.022);
};

/** How well each number of arrows (1 to MOST) fits beside the top column, with small shifts. */
export function arrowFits(photo: Rgba, h: Homography, board: Board): number[] {
  const right = Math.max(...board.slots.filter((s) => s.y === 0).map((s) => s.x)) + 1;
  // Down to the next column, whose tile would confuse it.
  const hgt = Math.min(0.74, ...board.slots.filter((s) => s.x === right).map((s) => s.y - 0.09)), most = Math.min(MOST, Math.floor((hgt - 0.03) / 0.121));
  const S = 0.08, w = 0.2, p = grey(photo, h, right + 0.18 - w / 2 - S, -S, w + 2 * S, hgt + S + 0.04);
  const cw = Math.round(w * PX), ch = Math.round(hgt * PX), fits: number[] = [];
  for (let n = 1; n <= most; n++) {
    const t = Float32Array.from({ length: cw * ch }, (_, i) => {
      let s = 0;
      for (let k = 0; k < 9; k++) s += +isArrow(((i % cw) + ((k % 3) + 0.5) / 3) / PX - w / 2, (Math.floor(i / cw) + (Math.floor(k / 3) + 0.5) / 3) / PX, n);
      return s / 9;
    });
    const mt = t.reduce((a, b) => a + b, 0) / t.length;
    let best = 0;
    for (let oy = 0; oy + ch <= p.H; oy++) for (let ox = 0; ox + cw <= p.W; ox++) {
      let sv = 0, svv = 0, stv = 0, stt = 0;
      for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) {
        const v = p.v[(oy + j) * p.W + ox + i], d = t[j * cw + i] - mt;
        sv += v;
        svv += v * v;
        stv += d * v;
        stt += d * d;
      }
      const dev = svv - (sv * sv) / (cw * ch);
      if (dev / (cw * ch) > 60) best = Math.max(best, stv / Math.sqrt(dev * stt));
    }
    fits.push(best);
  }
  return fits;
}

/** How bright the print in the badge's place is, against the board's print (1) and its background (0). */
export function badgeShare(photo: Rgba, h: Homography, board: Board, [x, y]: [number, number]): number {
  const all = grey(photo, h, 0, 0, board.w, board.h).v, spot = grey(photo, h, x - 0.2, y - 0.13, 0.4, 0.26).v;
  const dark = at(spot, 0.1), white = at(all, 0.97);
  return (at(spot, 0.93) - dark) / Math.max(20, white - dark);
}

/**
 * How much of the board's outermost line lies where the outline says, 0 to 1. The marks are small, so
 * they are only looked for when the outline is right on.
 */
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

export function readMarks(photo: Rgba, h: Homography, board: Board, shipType: ShipType): Marks {
  if (onFrame(photo, h, board) < ON_FRAME) return { energy: null, initiative: null };
  const spot = ENERGY_AT[shipType];
  let energy: boolean | null = null;
  if (spot) {
    const s = badgeShare(photo, h, board, spot);
    energy = flanks(photo, h, board, spot) > 0.25 ? null : s > 0.5 ? true : s < 0.3 ? false : null;
  }
  const fits = arrowFits(photo, h, board), ranked = fits.map((f, i) => [f, i + 1]).sort((a, b) => b[0] - a[0]);
  const initiative = ranked[0][0] > 0.55 && ranked[0][0] - (ranked[1]?.[0] ?? 0) > 0.05 ? ranked[0][1] : ranked[0][0] < 0.3 ? 0 : null;
  return { energy, initiative };
}
