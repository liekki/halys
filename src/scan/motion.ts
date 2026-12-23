// How far the live picture moved between frames, so that readings made with the outline elsewhere aren't mixed.
import type { Point, Rgba } from './geometry';

/** A frame made small, in grey: enough to follow the picture by. */
export interface Small {
  v: Float32Array;
  w: number;
  h: number;
  /** Frame pixels to one of its own. */
  by: number;
}

const LONG = 96; // the small picture's longer side
const REACH = 0.3; // furthest move looked for, as a share of the longer side
const STEP = 2; // of the first, rough search

export function shrink(photo: Rgba): Small {
  const by = Math.max(photo.width, photo.height) / LONG, w = Math.floor(photo.width / by), h = Math.floor(photo.height / by), v = new Float32Array(w * h), N = 4;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let k = 0; k < N * N; k++) {
        const i = (Math.floor((y + (Math.floor(k / N) + 0.5) / N) * by) * photo.width + Math.floor((x + ((k % N) + 0.5) / N) * by)) * 4;
        sum += 0.3 * photo.data[i] + 0.59 * photo.data[i + 1] + 0.11 * photo.data[i + 2];
      }
      v[y * w + x] = sum / (N * N);
    }
  return { v, w, h, by };
}

/** How alike the two are where they overlap once `b` is moved back by dx, dy: 1 = the same but for brightness. */
function alike(a: Small, b: Small, dx: number, dy: number, skip: number): number {
  let n = 0, sa = 0, sb = 0, aa = 0, bb = 0, ab = 0;
  for (let y = Math.max(0, -dy); y < Math.min(a.h, a.h - dy); y += skip)
    for (let x = Math.max(0, -dx); x < Math.min(a.w, a.w - dx); x += skip) {
      const p = a.v[y * a.w + x], q = b.v[(y + dy) * b.w + x + dx];
      n++;
      sa += p;
      sb += q;
      aa += p * p;
      bb += q * q;
      ab += p * q;
    }
  return (ab - (sa * sb) / n) / (Math.sqrt(Math.max(0, aa - (sa * sa) / n) * Math.max(0, bb - (sb * sb) / n)) || 1);
}

/** How far things moved from `a` to `b`, in frame pixels, and how alike the two then are. */
export function movedBetween(a: Small, b: Small): { by: Point; alike: number } {
  if (a.w !== b.w || a.h !== b.h) return { by: [0, 0], alike: 0 };
  const reach = Math.round((LONG * REACH) / STEP) * STEP;
  let best = -1, x = 0, y = 0;
  const go = (dx: number, dy: number, skip: number) => {
    const v = alike(a, b, dx, dy, skip);
    if (v > best) [best, x, y] = [v, dx, dy];
  };
  for (let dy = -reach; dy <= reach; dy += STEP) for (let dx = -reach; dx <= reach; dx += STEP) if (Math.abs(dx) < a.w * 0.6 && Math.abs(dy) < a.h * 0.6) go(dx, dy, 2);
  best = -1;
  const [cx, cy] = [x, y];
  for (let dy = cy - 1; dy <= cy + 1; dy++) for (let dx = cx - 1; dx <= cx + 1; dx++) go(dx, dy, 1);
  return { by: [x * a.by, y * a.by], alike: best };
}

/** Below this likeness the picture can't be followed. Frames of a real, quickly moved recording were 0.59 alike or more. */
const LOST = 0.4;
/** The frame compared with is replaced once this far off (a share of the longer side), so that small errors don't add up. */
const FAR = 0.1;

/** Follows the picture from frame to frame: gives where it is, in frame pixels from where it began. */
export function follower(): (photo: Rgba) => Point {
  let from: { small: Small; at: Point } | null = null;
  return (photo) => {
    const small = shrink(photo);
    if (!from) return (from = { small, at: [0, 0] }).at;
    const m = movedBetween(from.small, small);
    // Lost: anywhere, so long as it is far from all before.
    const at: Point = m.alike < LOST ? [from.at[0] + 10 * LONG * small.by, from.at[1]] : [from.at[0] + m.by[0], from.at[1] + m.by[1]];
    if (m.alike < LOST || Math.hypot(...m.by) > FAR * LONG * small.by) from = { small, at };
    return at;
  };
}
