// The marks printed around a blueprint that tell species apart: its built-in energy and its initiative
// arrows. Places are in board units, measured on the Eridani and Terran board scans.
import type { ShipType } from '../data/types';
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

function grey(photo: Rgba, h: Homography, x: number, y: number, w: number, hgt: number) {
  const W = Math.round(w * PX), H = Math.round(hgt * PX), { data } = cutOut(photo, h, x, y, w, hgt, W, H);
  return { W, H, v: Float32Array.from({ length: W * H }, (_, i) => 0.3 * data[i * 4] + 0.59 * data[i * 4 + 1] + 0.11 * data[i * 4 + 2]) };
}
const at = (v: Float32Array, q: number) => Float32Array.from(v).sort()[Math.min(v.length - 1, Math.floor(v.length * q))];

/** n arrows in a column, white on black, as printed: tips up, notched below. */
const isArrow = (x: number, y: number, n: number) => {
  const k = Math.floor((y - 0.058) / 0.121), t = y - 0.058 - k * 0.121;
  if (k < 0 || k >= n || t > 0.104) return false;
  const half = (t / 0.104) * 0.07;
  return Math.abs(x) <= half && !(t > 0.075 && Math.abs(x) < ((t - 0.075) / 0.029) * 0.022);
};

/** How well each number of arrows (1 to MOST) fits beside the top column, with small shifts. */
export function arrowFits(photo: Rgba, h: Homography, right: number): number[] {
  const S = 0.08, w = 0.2, hgt = 0.74, p = grey(photo, h, right + 0.18 - w / 2 - S, -S, w + 2 * S, hgt + 2 * S);
  const cw = Math.round(w * PX), ch = Math.round(hgt * PX), fits: number[] = [];
  for (let n = 1; n <= MOST; n++) {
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

export function readMarks(photo: Rgba, h: Homography, board: Board, shipType: ShipType): Marks {
  const spot = ENERGY_AT[shipType];
  let energy: boolean | null = null;
  if (spot) {
    const s = badgeShare(photo, h, board, spot);
    energy = s > 0.5 ? true : s < 0.3 ? false : null;
  }
  const right = Math.max(...board.slots.filter((s) => s.y === 0).map((s) => s.x)) + 1;
  const fits = arrowFits(photo, h, right), ranked = fits.map((f, i) => [f, i + 1]).sort((a, b) => b[0] - a[0]);
  const initiative = ranked[0][0] > 0.55 && ranked[0][0] - ranked[1][0] > 0.05 ? ranked[0][1] : ranked[0][0] < 0.3 ? 0 : null;
  return { energy, initiative };
}
