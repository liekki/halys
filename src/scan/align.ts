// Moves a roughly placed outline onto the blueprint's printed frame: the bright lines around every slot.
import { apply, convex, cornersOf, cutOut, homography, type Board, type Point, type Rgba } from './geometry';

const PX = 40; // working pixels per slot
const PAD = 0.4; // slots of surroundings kept, so the frame can be found outside the outline
/** The board's outer line runs this far outside the slots (measured on the board scans). */
export const OUTER = 0.055;
/** Working pixels to a line's surroundings: clear of the board's double line. */
const SIDE = 5;
const STARTS = 16;
/** What the lines between slots and the outermost line count for, against 1 for the slots' own outer edges. */
const BETWEEN = 0.3, OUTERMOST = 4;
/** The frame has to stand out this much more than where the outline was, or the outline stays. */
const GAIN = 1.08;

type LinePoint = [x: number, y: number, weight: number];

/**
 * Points along the printed lines, in board units: on level lines, then on upright ones. Tiles hide the
 * lines between slots and have edges of their own near them, so the board's outermost line counts most.
 */
function linePoints(b: Board): [LinePoint[], LinePoint[]] {
  const out: [LinePoint[], LinePoint[]] = [[], []], N = 14;
  const has = (x: number, y: number) => b.slots.some((s) => x > s.x && x < s.x + 1 && y > s.y && y < s.y + 1);
  for (const s of b.slots)
    for (let i = 0; i < N; i++) {
      const t = (i + 0.5) / N;
      for (const [x, y, dx, dy] of [[s.x + t, s.y, 0, -1], [s.x + t, s.y + 1, 0, 1], [s.x, s.y + t, -1, 0], [s.x + 1, s.y + t, 1, 0]] as const) {
        const line = out[dx ? 1 : 0];
        const inner = has(x + dx * 0.1, y + dy * 0.1);
        line.push([x, y, inner ? BETWEEN : 1]);
        if (!inner) line.push([x + dx * OUTER, y + dy * OUTER, OUTERMOST]);
      }
    }
  return out;
}

function boxBlur(a: Float32Array, w: number, h: number, r: number): Float32Array {
  let from = a;
  for (const [len, lines, step, jump] of [[w, h, 1, w], [h, w, w, 1]]) {
    const to = new Float32Array(a.length);
    for (let l = 0; l < lines; l++) {
      const at = (i: number) => from[l * jump + Math.max(0, Math.min(len - 1, i)) * step];
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += at(i);
      for (let i = 0; i < len; i++) {
        to[l * jump + i * step] = sum / (2 * r + 1);
        sum += at(i + r + 1) - at(i - r);
      }
    }
    from = to;
  }
  return from;
}

/** The outline's corners in the photo, moved onto the frame where one is found. */
export function align(photo: Rgba, board: Board, corners: Point[]): Point[] {
  const flat = homography(cornersOf(board), corners);
  if (!flat) return corners;
  const W = Math.round((board.w + 2 * PAD) * PX), H = Math.round((board.h + 2 * PAD) * PX);
  const pic = cutOut(photo, flat, -PAD, -PAD, board.w + 2 * PAD, board.h + 2 * PAD, W, H).data;
  const grey = new Float32Array(W * H);
  for (let i = 0; i < grey.length; i++) grey[i] = 0.3 * pic[i * 4] + 0.59 * pic[i * 4 + 1] + 0.11 * pic[i * 4 + 2];
  // Thin bright lines, level and upright apart: brighter than both sides, capped so print doesn't outweigh the frame.
  const ridges = [W, 1].map((step) =>
    grey.map((v, i) => {
      const side = Math.max(grey[i - SIDE * step] ?? 255, grey[i + SIDE * step] ?? 255);
      return Math.min(1, Math.max(0, (v - side) / (side + 25)) * 2);
    }),
  );
  const [middle, fine] = [3, 1].map((r) => ridges.map((m) => boxBlur(m, W, H, r)));
  const pts = linePoints(board), count = pts.flat().reduce((t, p) => t + p[2], 0), home = cornersOf(board);
  const score = (q: Point[], maps: Float32Array[]) => {
    const h = homography(home, q);
    if (!h || !convex(q)) return 0;
    let sum = 0;
    maps.forEach((map, k) => {
      for (const p of pts[k]) {
        const [x, y] = apply(h, [p[0], p[1]]), i = Math.round((x + PAD) * PX - 0.5), j = Math.round((y + PAD) * PX - 0.5);
        if (i >= 0 && j >= 0 && i < W && j < H) sum += map[j * W + i] * p[2];
      }
    });
    return sum / count;
  };
  const moves: ((q: Point[], d: number) => Point[])[] = [];
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) moves.push((c, d) => c.map(([x, y]) => [x + dx * d, y + dy * d]));
  for (const s of [1, -1]) {
    moves.push((c, d) => c.map(([x, y]) => [x + (s * d * (x - board.w / 2)) / board.w, y]), (c, d) => c.map(([x, y]) => [x, y + (s * d * (y - board.h / 2)) / board.h]));
  }
  for (let k = 0; k < 4; k++) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) moves.push((c, d) => c.map(([x, y], i) => (i === k ? [x + dx * d, y + dy * d] : [x, y])));
  // Shifted and stretched outlines, and the best few of them moved step by step. Several, because lines
  // inside the slots (under each part's name) can hold an outline that started nearer to them.
  const starts: { q: Point[]; v: number }[] = [];
  for (let y = -0.24; y <= 0.25; y += 0.06) for (let x = -0.24; x <= 0.25; x += 0.06) for (const sx of [0.93, 1, 1.07]) for (const sy of [0.93, 1, 1.07]) {
    const q = home.map(([a, b]): Point => [(a - board.w / 2) * sx + board.w / 2 + x, (b - board.h / 2) * sy + board.h / 2 + y]);
    starts.push({ q, v: score(q, middle) });
  }
  starts.sort((a, b) => b.v - a.v);
  let best = 0, found = home;
  for (const start of [home, ...starts.slice(0, STARTS).map((x) => x.q)]) {
    let q = start, v = 0;
    for (const [d, map] of [[0.06, middle], [0.03, middle], [0.03, fine], [0.01, fine]] as const) {
      v = score(q, map);
      for (let round = 0, on = true; on && round < 12; round++) {
        on = false;
        for (const m of moves) {
          const c = m(q, d), w = score(c, map);
          if (w > v + 1e-6) [v, q, on] = [w, c, true];
        }
      }
    }
    if (v > best) [best, found] = [v, q];
  }
  if (best < score(home, fine) * GAIN) return corners;
  return found.map((p) => apply(flat, p));
}
