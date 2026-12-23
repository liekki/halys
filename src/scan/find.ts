// Finds the marks printed beside a blueprint by their shape, near where they should be. Tiles pull the
// outline off by up to a third of a slot, so the marks are looked for and not just looked at.
import { cutOut, type Homography, type Rgba } from './geometry';

const PX = 60;
/** How far around its place a mark is looked for, in slots. */
const AROUND = 0.42;
const SCALES = [0.86, 0.93, 1, 1.08, 1.16];

/** A mark's drawing: brightness 0 to 1 at a point (in slots, from its middle), or null where it varies. */
export interface Drawing {
  /** Half its width and height. */
  w: number;
  h: number;
  at: (x: number, y: number) => number | null;
}

const inPolygon = (p: readonly (readonly [number, number])[], x: number, y: number) => {
  let inside = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, yi] = p[i], [xj, yj] = p[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

const BOLT = [[-0.02, -0.018], [0.073, -0.013], [0.071, -0.073], [0.142, 0.023], [0.06, 0.021], [0.069, 0.088]] as const;
/** The energy badge: a blue box with cut corners, a number (any) and a bolt. Measured on the board scans. */
export const BADGE: Drawing = {
  w: 0.23,
  h: 0.18,
  at: (x, y) => {
    const ax = Math.abs(x), ay = Math.abs(y), edge = Math.max(ax - 0.18, ay - 0.135, (ax + ay - 0.275) / Math.SQRT2);
    if (Math.abs(edge) < 0.006) return 1;
    if (edge > 0) return ax > 0.18 && ay < 0.07 ? null : 0.1; // its side lines go up on some ships and down on others
    if (x < -0.03 && ax < 0.13 && ay < 0.105) return null;
    return inPolygon(BOLT, x, y) ? 1 : 0.35;
  },
};

/** Rho Indi's built-in shield, where others have the energy badge: -1 in a black square with a white rim, in a blue box. Measured on a photo. */
export const SHIELD: Drawing = {
  w: 0.235,
  h: 0.21,
  at: (x, y) => {
    const ax = Math.abs(x), ay = Math.abs(y), box = Math.max(ax - 0.211, ay - 0.192, (ax + ay - 0.363) / Math.SQRT2);
    if (Math.abs(box) < 0.007) return 1;
    if (box > 0) return ax > 0.211 ? null : 0.2; // its side lines
    const qx = ax - 0.088, qy = ay - 0.087, rim = Math.hypot(Math.max(0, qx), Math.max(0, qy)) + Math.min(0, Math.max(qx, qy)) - 0.05;
    if (Math.abs(rim) < 0.007) return 1;
    if (rim > 0) return 0.4;
    return (x > -0.065 && x < -0.005 && ay < 0.016) || (x > 0.013 && x < 0.052 && ay < 0.077) ? 1 : 0;
  },
};

const STEP = 0.105; // from one arrow to the next
/** n initiative arrows between their brackets, white on black. Its middle is `arrowsMiddle(n)` below the slots' top. */
export const arrows = (n: number): Drawing => {
  const h = (0.16 + STEP * (n - 1)) / 2 + 0.025;
  return {
    w: 0.115,
    h,
    at: (x, y) => {
      const ax = Math.abs(x), v = y + h - 0.025; // from the upper bracket
      if ((Math.abs(v) < 0.006 && ax < 0.085) || (Math.abs(v - 0.16 - STEP * (n - 1)) < 0.006 && ax < 0.095)) return 1;
      const k = Math.min(n - 1, Math.floor((v - 0.023) / STEP));
      for (const i of [k, k - 1]) {
        const t = v - 0.023 - i * STEP;
        if (i >= 0 && t >= 0 && t <= 0.115 && ax <= (t / 0.115) * 0.072 && !(t > 0.09 && ax < ((t - 0.09) / 0.025) * 0.02)) return 1;
      }
      return 0.05;
    },
  };
};
export const arrowsMiddle = (n: number) => 0.045 + (0.16 + STEP * (n - 1)) / 2;

/** How well the drawing fits its best place around (x, y), up to 1, and that place. */
export function findMark(photo: Rgba, home: Homography, [x, y]: [number, number], d: Drawing): { fit: number; x: number; y: number } {
  const rx = AROUND + d.w * 1.2, ry = AROUND + d.h * 1.2, W = Math.round(2 * rx * PX), H = Math.round(2 * ry * PX), { data } = cutOut(photo, home, x - rx, y - ry, 2 * rx, 2 * ry, W, H);
  const v = Float32Array.from({ length: W * H }, (_, i) => 0.3 * data[i * 4] + 0.59 * data[i * 4 + 1] + 0.11 * data[i * 4 + 2]);
  let best = { fit: 0, x, y };
  for (const s of SCALES) {
    // The drawing as offsets into the picture, averaged over each pixel.
    const w = Math.round(2 * d.w * s * PX), h = Math.round(2 * d.h * s * PX), off: number[] = [], val: number[] = [];
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        let sum = 0, open = false;
        for (let k = 0; k < 16 && !open; k++) {
          const b = d.at(((i + ((k % 4) + 0.5) / 4) / w - 0.5) * 2 * d.w, ((j + (Math.floor(k / 4) + 0.5) / 4) / h - 0.5) * 2 * d.h);
          if (b === null) open = true;
          else sum += b / 16;
        }
        if (!open) {
          off.push(j * W + i);
          val.push(sum);
        }
      }
    const n = off.length, mean = val.reduce((a, b) => a + b, 0) / n, t = val.map((q) => q - mean), tt = Math.sqrt(t.reduce((a, b) => a + b * b, 0));
    const fitAt = (px: number, py: number) => {
      if (px < 0 || py < 0 || px + w > W || py + h > H) return 0;
      const at = py * W + px;
      let sv = 0, svv = 0, stv = 0;
      for (let i = 0; i < n; i++) {
        const q = v[at + off[i]];
        sv += q;
        svv += q * q;
        stv += t[i] * q;
      }
      const dev = svv - (sv * sv) / n;
      return dev / n > 60 ? stv / (Math.sqrt(dev) * tt) : 0;
    };
    let top = { f: 0, px: 0, py: 0 };
    for (let py = 0; py + h <= H; py += 2) for (let px = 0; px + w <= W; px += 2) {
      const f = fitAt(px, py);
      if (f > top.f) top = { f, px, py };
    }
    for (const [dx, dy] of [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]) {
      const f = fitAt(top.px + dx, top.py + dy);
      if (f > top.f) top = { f, px: top.px + dx, py: top.py + dy };
    }
    if (top.f > best.fit) best = { fit: top.f, x: x - rx + (top.px + w / 2) / PX, y: y - ry + (top.py + h / 2) / PX };
  }
  return best;
}
