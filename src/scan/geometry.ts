// Where a blueprint appears in the camera picture, and cutting its slots back out of a photo.
import type { LaidColumn } from '../data/boardLayout';

export type Point = [number, number];
export type Vec3 = [number, number, number];
export type Rgba = { data: Uint8ClampedArray; width: number; height: number };
/** 3×3 matrix, row-major, last entry 1. */
export type Homography = number[];

/** A blueprint's slots in board units (one slot = 1×1, y down), moved so the top left is 0,0. */
export interface Board {
  w: number;
  h: number;
  slots: { slot: number; x: number; y: number }[];
}

export function boardOf(cols: LaidColumn[]): Board {
  const slots = cols.flatMap((c) => c.nodes.map((n) => ({ slot: n.slot, x: c.x, y: c.y + n.dy })));
  const x0 = Math.min(...slots.map((s) => s.x)), y0 = Math.min(...slots.map((s) => s.y));
  for (const s of slots) {
    s.x -= x0;
    s.y -= y0;
  }
  return { w: Math.max(...slots.map((s) => s.x)) + 1, h: Math.max(...slots.map((s) => s.y)) + 1, slots };
}

export const cornersOf = (b: { w: number; h: number }): Point[] => [[0, 0], [b.w, 0], [b.w, b.h], [0, b.h]];
/** Whether two blueprints' slots lie alike, so that either's outline reads both. */
export const sameBoard = (a: Board, b: Board) => a.slots.length === b.slots.length && a.slots.every((s) => b.slots.some((t) => t.slot === s.slot && Math.hypot(t.x - s.x, t.y - s.y) < 0.01));
export const squareAt = (x: number, y: number): Point[] => [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]];

const RAD = Math.PI / 180;

/** World "up" in screen axes (x right, y up, z out of the screen), from deviceorientation angles. */
export function upFromAngles(beta: number, gamma: number, screenAngle = 0): Vec3 {
  const b = beta * RAD, g = gamma * RAD;
  const x = -Math.cos(b) * Math.sin(g), y = Math.sin(b), z = Math.cos(b) * Math.cos(g);
  switch (((screenAngle % 360) + 360) % 360) {
    case 90: return [-y, x, z];
    case 180: return [-x, -y, z];
    case 270: return [y, -x, z];
    default: return [x, y, z];
  }
}
export const upFromTilt = (deg: number): Vec3 => [0, Math.sin(deg * RAD), Math.cos(deg * RAD)];
/** Degrees away from looking straight down. */
export const tiltOf = (up: Vec3) => Math.acos(Math.max(-1, Math.min(1, up[2]))) / RAD;

/** Focal length in pixels for a picture whose long side spans `fov` degrees. */
export const focal = (longSide: number, fov: number) => longSide / 2 / Math.tan((fov * RAD) / 2);

/**
 * How a flat board looks to a camera held at `up`: maps board points to view pixels, with the board
 * as large as fits in `box`.
 */
export function boardProjector(
  b: { w: number; h: number },
  up: Vec3,
  f: number,
  view: { w: number; h: number },
  box: { x: number; y: number; w: number; h: number },
): (p: Point) => Point {
  const [nx, ny, nz] = up;
  const l = Math.hypot(ny * nx, 1 - ny * ny, ny * nz) || 1;
  const ey: Vec3 = [(-ny * nx) / l, (1 - ny * ny) / l, (-ny * nz) / l];
  const ex: Vec3 = [ey[1] * nz - ey[2] * ny, ey[2] * nx - ey[0] * nz, ey[0] * ny - ey[1] * nx];
  let c: Vec3 = [0, 0, -6]; // the board's centre, in front of the camera
  const project = ([x, y]: Point): Point => {
    const X = x - b.w / 2, Y = b.h / 2 - y;
    const z = Math.max(0.05, -(c[2] + X * ex[2] + Y * ey[2]));
    return [view.w / 2 + (f * (c[0] + X * ex[0] + Y * ey[0])) / z, view.h / 2 - (f * (c[1] + X * ex[1] + Y * ey[1])) / z];
  };
  for (let i = 0; i < 40; i++) {
    const q = cornersOf(b).map(project), xs = q.map((p) => p[0]), ys = q.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const s = Math.max(0.6, Math.min(1.6, Math.max((x1 - x0) / box.w, (y1 - y0) / box.h)));
    const d = -c[2] / f;
    c = [(c[0] + (box.x + box.w / 2 - (x0 + x1) / 2) * d) * s, (c[1] - (box.y + box.h / 2 - (y0 + y1) / 2) * d) * s, c[2] * s];
  }
  return project;
}

/** The homography taking four points to four others; null when no usable one exists. */
export function homography(src: Point[], dst: Point[]): Homography | null {
  const A: number[][] = [];
  src.forEach(([x, y], i) => {
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  });
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-9) return null;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const k = A[r][c] / A[c][c];
      for (let j = c; j < 9; j++) A[r][j] -= k * A[c][j];
    }
  }
  return [...A.map((r, i) => r[8] / r[i]), 1];
}

export function apply(h: Homography, [x, y]: Point): Point {
  const w = h[6] * x + h[7] * y + h[8];
  return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w];
}

/** Four corners in order around a convex shape: anything else can't be a board seen by a camera. */
export function convex(q: Point[]): boolean {
  return q.every((a, i) => {
    const b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) > 0;
  });
}

/**
 * Cuts a rectangle of the board (board units) out of the photo as a straight-on picture. Large slots
 * are averaged down, not skipped over, so fine print doesn't turn to noise. Outside the photo is black.
 */
export function cutOut(photo: Rgba, h: Homography, x: number, y: number, w: number, hgt: number, outW: number, outH: number): Rgba {
  const out = new Uint8ClampedArray(outW * outH * 4), src = photo.data, W = photo.width, H = photo.height;
  const mid = apply(h, [x + w / 2, y + hgt / 2]);
  const near = apply(h, [x + w / 2 + w / outW, y + hgt / 2]), below = apply(h, [x + w / 2, y + hgt / 2 + hgt / outH]);
  const step = Math.max(Math.hypot(near[0] - mid[0], near[1] - mid[1]), Math.hypot(below[0] - mid[0], below[1] - mid[1]));
  const n = Math.max(1, Math.min(6, Math.ceil(step)));
  for (let j = 0; j < outH; j++)
    for (let i = 0; i < outW; i++) {
      let r = 0, g = 0, b = 0;
      for (let k = 0; k < n * n; k++) {
        const [u, v] = apply(h, [x + ((i + ((k % n) + 0.5) / n) / outW) * w, y + ((j + (Math.floor(k / n) + 0.5) / n) / outH) * hgt]);
        const fu = u - 0.5, fv = v - 0.5, a = Math.floor(fu), c = Math.floor(fv);
        if (!(a >= 0 && c >= 0 && a < W - 1 && c < H - 1)) continue;
        const p = (c * W + a) * 4, q = p + W * 4, s = fu - a, t = fv - c;
        const w00 = (1 - s) * (1 - t), w10 = s * (1 - t), w01 = (1 - s) * t, w11 = s * t;
        r += src[p] * w00 + src[p + 4] * w10 + src[q] * w01 + src[q + 4] * w11;
        g += src[p + 1] * w00 + src[p + 5] * w10 + src[q + 1] * w01 + src[q + 5] * w11;
        b += src[p + 2] * w00 + src[p + 6] * w10 + src[q + 2] * w01 + src[q + 6] * w11;
      }
      const o = (j * outW + i) * 4, m = n * n;
      out[o] = r / m;
      out[o + 1] = g / m;
      out[o + 2] = b / m;
      out[o + 3] = 255;
    }
  return { data: out, width: outW, height: outH };
}

/** A slot's picture for the recogniser: 80 pixels for the slot, and a margin wide enough for a tile lying off its place. */
export const SLOT_PX = 80;
export const CROP_MARGIN = 0.35;
export const CROP = SLOT_PX * (1 + 2 * CROP_MARGIN);
export const cutSlot = (photo: Rgba, h: Homography, x: number, y: number) =>
  cutOut(photo, h, x - CROP_MARGIN, y - CROP_MARGIN, 1 + 2 * CROP_MARGIN, 1 + 2 * CROP_MARGIN, CROP, CROP);
