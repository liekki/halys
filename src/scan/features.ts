// A tile picture reduced to what tells tiles apart: edge directions (name, icon, numbers) and colour
// (dice). Both are relative to their surroundings, so uneven or tinted light changes them little.
// Shared by the app and scripts/tile-features.mjs, so it imports nothing.
interface Picture {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

const N = 48; // tile sampled at N×N
const CELL = 4;
export const GRID = N / CELL;
const BINS = 8;
export const EDGE_LEN = GRID * GRID * BINS;
export const COLOUR_LEN = GRID * GRID * 2;

export interface Features {
  /** Unit length. */
  edges: Float32Array;
  /** Colour difference from the tile's background per cell: red–green, then yellow–blue. */
  colour: Float32Array;
}

/** Where the tile lies in the picture, in pixels: its centre, side and rotation (radians). */
export interface Place {
  x: number;
  y: number;
  side: number;
  turn: number;
}

const patch = new Float32Array((N + 2) * (N + 2) * 3);
const raw = new Float32Array(EDGE_LEN);

export function features(pic: Picture, at: Place): Features {
  const M = N + 2, { data, width: W, height: H } = pic;
  const cos = (Math.cos(at.turn) * at.side) / N, sin = (Math.sin(at.turn) * at.side) / N;
  for (let j = 0; j < M; j++)
    for (let i = 0; i < M; i++) {
      const dx = i - 1 + 0.5 - N / 2, dy = j - 1 + 0.5 - N / 2;
      const u = Math.max(0, Math.min(W - 1.001, at.x + dx * cos - dy * sin - 0.5)), v = Math.max(0, Math.min(H - 1.001, at.y + dx * sin + dy * cos - 0.5));
      const a = Math.floor(u), b = Math.floor(v), s = u - a, t = v - b, p = (b * W + a) * 4, q = p + W * 4, o = (j * M + i) * 3;
      for (let k = 0; k < 3; k++) patch[o + k] = (data[p + k] * (1 - s) + data[p + 4 + k] * s) * (1 - t) + (data[q + k] * (1 - s) + data[q + 4 + k] * s) * t;
    }
  return { edges: edges(M), colour: colour(M) };
}

const luma = (o: number) => 0.3 * patch[o] + 0.59 * patch[o + 1] + 0.11 * patch[o + 2];

function edges(M: number): Float32Array {
  raw.fill(0);
  for (let j = 1; j <= N; j++)
    for (let i = 1; i <= N; i++) {
      const o = (j * M + i) * 3, gx = luma(o + 3) - luma(o - 3), gy = luma(o + M * 3) - luma(o - M * 3), mag = Math.hypot(gx, gy);
      if (mag < 1e-3) continue;
      // Shared between the two nearest directions and the four nearest cells.
      const dir = ((Math.atan2(gy, gx) / (2 * Math.PI) + 1) * BINS) % BINS, d0 = Math.floor(dir) % BINS, fd = dir - Math.floor(dir);
      const cx = (i - 0.5) / CELL - 0.5, cy = (j - 0.5) / CELL - 0.5, x0 = Math.floor(cx), y0 = Math.floor(cy), fx = cx - x0, fy = cy - y0;
      for (let k = 0; k < 4; k++) {
        const x = x0 + (k & 1), y = y0 + (k >> 1);
        if (x < 0 || y < 0 || x >= GRID || y >= GRID) continue;
        const w = mag * (k & 1 ? fx : 1 - fx) * (k >> 1 ? fy : 1 - fy), c = (y * GRID + x) * BINS;
        raw[c + d0] += w * (1 - fd);
        raw[c + ((d0 + 1) % BINS)] += w * fd;
      }
    }
  // Local contrast: each cell relative to its neighbourhood, with a floor so plain areas stay plain.
  const energy = new Float32Array(GRID * GRID);
  let mean = 0;
  for (let c = 0; c < energy.length; c++) {
    let e = 0;
    for (let k = 0; k < BINS; k++) e += raw[c * BINS + k] ** 2;
    energy[c] = e;
    mean += e / energy.length;
  }
  const out = new Float32Array(EDGE_LEN);
  let len = 0;
  for (let y = 0; y < GRID; y++)
    for (let x = 0; x < GRID; x++) {
      let e = 0, n = 0;
      for (let v = Math.max(0, y - 2); v <= Math.min(GRID - 1, y + 2); v++) for (let u = Math.max(0, x - 2); u <= Math.min(GRID - 1, x + 2); u++, n++) e += energy[v * GRID + u];
      const norm = Math.sqrt(e / n + 0.15 * mean) || 1;
      for (let k = 0; k < BINS; k++) {
        const o = (y * GRID + x) * BINS + k, v = Math.sqrt(raw[o] / norm);
        out[o] = v;
        len += v * v;
      }
    }
  len = Math.sqrt(len) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= len;
  return out;
}

const median = (a: Float32Array) => Float32Array.from(a).sort()[a.length >> 1];

function colour(M: number): Float32Array {
  const n = GRID * GRID, a = new Float32Array(n), b = new Float32Array(n), out = new Float32Array(COLOUR_LEN);
  for (let y = 0; y < GRID; y++)
    for (let x = 0; x < GRID; x++) {
      let r = 0, g = 0, bl = 0;
      for (let j = 1; j <= CELL; j++)
        for (let i = 1; i <= CELL; i++) {
          const o = ((y * CELL + j) * M + x * CELL + i) * 3;
          r += patch[o];
          g += patch[o + 1];
          bl += patch[o + 2];
        }
      const c = y * GRID + x, s = r + g + bl + 90 * CELL * CELL; // the floor keeps dark cells neutral
      a[c] = (r - g) / s;
      b[c] = ((r + g) / 2 - bl) / s;
    }
  const ma = median(a), mb = median(b);
  for (let c = 0; c < n; c++) {
    out[c] = a[c] - ma;
    out[n + c] = b[c] - mb;
  }
  return out;
}

/** What sets a tile apart: its edges less those of the average tile (all share a layout), unit length. */
export function distinct(f: Features, mean: Float32Array): Features {
  const edges = new Float32Array(EDGE_LEN);
  let len = 0;
  for (let i = 0; i < EDGE_LEN; i++) {
    edges[i] = f.edges[i] - mean[i];
    len += edges[i] ** 2;
  }
  len = Math.sqrt(len) || 1;
  for (let i = 0; i < EDGE_LEN; i++) edges[i] /= len;
  return { edges, colour: f.colour };
}

/** 1 = same tile, about 0 = nothing in common. Both sides from `distinct`. */
export function similarity(p: Features, r: Features): number {
  let dot = 0, diff = 0, size = 0;
  for (let i = 0; i < EDGE_LEN; i++) dot += p.edges[i] * r.edges[i];
  for (let i = 0; i < COLOUR_LEN; i++) {
    diff += (p.colour[i] - r.colour[i]) ** 2;
    size += p.colour[i] ** 2 + r.colour[i] ** 2;
  }
  return 0.7 * dot + 0.3 * (1 - Math.sqrt(diff / (size + 0.15)));
}
