// Artificial phone photos of blueprints, for testing the scanner without the physical game: tile
// pictures laid on a drawn board, seen at an angle, then blurred, lit unevenly, glared on and noised.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { apply, boardProjector, cornersOf, focal, homography, tiltOf, type Board, type Point, type Rgba, type Vec3 } from '../src/scan/geometry';

/** Where the third-party pictures are; a git worktree has none of its own. */
export const RESOURCES = process.env.SAROS_RESOURCES ?? 'resources';
const SCANS = join(RESOURCES, 'reference/luminary/src/assets/ship-parts');
const TTS = join(RESOURCES, 'reference/tts-eclipse/art');
const RULES = join(RESOURCES, 'eclipse-2nd-dawn-rules-eng-2020-03-13-web200-searchable.pdf');

export type Tiles = Record<string, Rgba>;

export function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function load(file: string, cut?: { left: number; top: number; width: number; height: number }): Promise<Rgba> {
  const s = sharp(file).removeAlpha();
  if (cut) s.extract(cut);
  const { data, info } = await s.resize(128, 128, { fit: 'fill' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8ClampedArray(data), width: info.width, height: info.height };
}

/** The scans the references are made from. */
export async function sameTiles(): Promise<Tiles | null> {
  if (!existsSync(SCANS)) return null;
  const files = readdirSync(SCANS).filter((f) => f.endsWith('.webp'));
  return Object.fromEntries(await Promise.all(files.map(async (f) => [f.slice(0, -5), await load(join(SCANS, f))] as const)));
}

/** Other pictures of the same tiles: Tabletop Simulator art. */
export async function simulatorTiles(): Promise<Tiles | null> {
  if (!existsSync(TTS)) return null;
  const ids = ['electron_computer', 'hull', 'ion_cannon', 'nuclear_drive', 'nuclear_source', 'plasma_cannon'];
  const name = (id: string) => id.replace(/(^|_)\w/g, (m) => m.toUpperCase());
  return Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await load(join(TTS, `${name(id)}_Parts.jpg`), { left: 0, top: 0, width: 256, height: 256 })] as const)));
}

/** Other pictures of the same tiles: rulebook p. 19 (small, about 79 pixels each). */
export async function rulebookTiles(): Promise<Tiles | null> {
  const at: Record<string, Point> = {
    gluon_computer: [22, 28], positron_computer: [200, 28], electron_computer: [377, 28], phase_shield: [829, 28], gauss_shield: [1006, 28],
    antimatter_cannon: [22, 243], soliton_cannon: [200, 243], plasma_cannon: [377, 243], ion_cannon: [553, 243], plasma_missile: [829, 243], flux_missile: [1006, 243],
    conifold_field: [22, 459], improved_hull: [200, 459], hull: [377, 459],
  };
  if (!existsSync(RULES)) return null;
  const dir = mkdtempSync(join(tmpdir(), 'saros-rules-'));
  try {
    execFileSync('pdftoppm', ['-r', '200', '-f', '19', '-l', '19', '-png', '-singlefile', RULES, join(dir, 'p')]);
    return Object.fromEntries(
      await Promise.all(Object.entries(at).map(async ([id, [x, y]]) => [id, await load(join(dir, 'p.png'), { left: Math.round(145 + x / 2), top: Math.round(500 + y / 2), width: 79, height: 79 })] as const)),
    );
  } catch {
    return null; // pdftoppm isn't installed
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const S = 128; // board pixels per slot
const PAD = 1; // slots of table around the board

/** The board straight on: slots with a frame and a faint pattern, tiles laid slightly askew on some. */
function drawBoard(board: Board, parts: (string | null)[], tiles: Tiles, rnd: () => number): Rgba {
  const width = Math.round((board.w + 2 * PAD) * S), height = Math.round((board.h + 2 * PAD) * S), data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const star = rnd() < 0.002 ? 150 : 0;
    data.set([14 + star, 18 + star, 28 + star, 255], i * 4);
  }
  board.slots.forEach((s) => {
    const x0 = Math.round((s.x + PAD) * S), y0 = Math.round((s.y + PAD) * S);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const edge = Math.min(x, y, S - 1 - x, S - 1 - y) < 2, line = x % 16 === 0 || y % 16 === 0 || Math.abs(Math.hypot(x - 64, y - 64) - 45) < 1;
      data.set(edge ? [225, 232, 240, 255] : line ? [58, 92, 124, 255] : [44, 76, 108, 255], ((y0 + y) * width + x0 + x) * 4);
    }
    // The real boards' second line, just outside the slots.
    const O = Math.round(0.055 * S), inSlot = (x: number, y: number) => board.slots.some((o) => x >= (o.x + PAD) * S && x < (o.x + PAD + 1) * S && y >= (o.y + PAD) * S && y < (o.y + PAD + 1) * S);
    for (let k = 0; k < S; k++)
      for (const [x, y] of [[k, -O], [k, 1 - O], [k, S - 2 + O], [k, S - 1 + O], [-O, k], [1 - O, k], [S - 2 + O, k], [S - 1 + O, k]])
        if (!inSlot(x0 + x, y0 + y)) data.set([225, 232, 240, 255], ((y0 + y) * width + x0 + x) * 4);
    const id = parts[s.slot], t = id && tiles[id];
    if (!t) return;
    const size = S * (0.95 + rnd() * 0.05), turn = (rnd() - 0.5) * 0.07, cx = x0 + S / 2 + (rnd() - 0.5) * 6, cy = y0 + S / 2 + (rnd() - 0.5) * 6;
    for (let y = -70; y < 70; y++) for (let x = -70; x < 70; x++) {
      const u = ((x * Math.cos(turn) + y * Math.sin(turn)) / size + 0.5) * t.width, v = ((-x * Math.sin(turn) + y * Math.cos(turn)) / size + 0.5) * t.height;
      if (u < 0 || v < 0 || u >= t.width || v >= t.height) continue;
      const o = (Math.floor(v) * t.width + Math.floor(u)) * 4;
      data.set(t.data.subarray(o, o + 4), (Math.round(cy + y) * width + Math.round(cx + x)) * 4);
    }
  });
  return { data, width, height };
}

function blur(im: Float32Array, w: number, h: number, r: number) {
  const tmp = new Float32Array(im.length), n = 2 * r + 1;
  for (const [from, to, len, lines, step, jump] of [[im, tmp, w, h, 3, w * 3], [tmp, im, h, w, w * 3, 3]] as const)
    for (let l = 0; l < lines; l++) for (let c = 0; c < 3; c++) {
      const at = (i: number) => l * jump + Math.max(0, Math.min(len - 1, i)) * step + c;
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += from[at(i)];
      for (let i = 0; i < len; i++) {
        to[at(i)] = sum / n;
        sum += from[at(i + r + 1)] - from[at(i - r)];
      }
    }
}

export interface Shot {
  photo: Rgba;
  /** Where the app thinks the board's corners are: slightly off, as a hand-held outline would be. */
  corners: Point[];
  tilt: number;
}

export function takePhoto(board: Board, parts: (string | null)[], tiles: Tiles, rnd: () => number): Shot {
  const flat = drawBoard(board, parts, tiles, rnd), w = 780, h = 1040;
  const a = (rnd() * 45 * Math.PI) / 180, side = (rnd() - 0.5) * 0.5; // up to 45° from above, partly sideways
  const up: Vec3 = [Math.sin(a) * Math.sin(side), Math.sin(a) * Math.cos(side), Math.cos(a)];
  const project = boardProjector(board, up, focal(h, 67), { w, h }, { x: 40, y: 60, w: w - 80, h: h - 120 });
  const q = cornersOf(board), back = homography(q.map(project), q)!;
  const im = new Float32Array(w * h * 3);
  const gain = 0.5 + rnd() * 0.6, gx = (rnd() - 0.5) * 0.9, gy = (rnd() - 0.5) * 0.9, warm = rnd() * 0.45; // lamp strength, falloff, tint
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [bx, by] = apply(back, [x + 0.5, y + 0.5]);
    const u = Math.max(0, Math.min(flat.width - 1.001, (bx + PAD) * S - 0.5)), v = Math.max(0, Math.min(flat.height - 1.001, (by + PAD) * S - 0.5));
    const i = Math.floor(u), j = Math.floor(v), s = u - i, t = v - j, p = (j * flat.width + i) * 4, r = p + flat.width * 4;
    const light = gain * (1 + gx * (x / w - 0.5) + gy * (y / h - 0.5));
    for (let k = 0; k < 3; k++) {
      const c = (flat.data[p + k] * (1 - s) + flat.data[p + 4 + k] * s) * (1 - t) + (flat.data[r + k] * (1 - s) + flat.data[r + 4 + k] * s) * t;
      im[(y * w + x) * 3 + k] = c * light * (k === 0 ? 1 + warm * 0.4 : k === 2 ? 1 - warm : 1);
    }
  }
  // Reflections: soft bright spots, most of a slot wide.
  const slot = Math.hypot(...(project([1, 0]).map((v, i) => v - project([0, 0])[i]) as Point));
  for (let n = Math.floor(rnd() * 3); n > 0; n--) {
    const [cx, cy] = project([rnd() * board.w, rnd() * board.h]), rx = slot * (0.2 + rnd() * 0.35), ry = slot * (0.1 + rnd() * 0.2), power = 80 + rnd() * 170;
    for (let y = Math.max(0, Math.floor(cy - 3 * ry)); y < Math.min(h, cy + 3 * ry); y++) for (let x = Math.max(0, Math.floor(cx - 3 * rx)); x < Math.min(w, cx + 3 * rx); x++) {
      const add = power * Math.exp(-((x - cx) ** 2) / (2 * rx * rx) - (y - cy) ** 2 / (2 * ry * ry));
      for (let k = 0; k < 3; k++) im[(y * w + x) * 3 + k] += add;
    }
  }
  const r = Math.floor(rnd() * slot * 0.022); // out of focus or shaken
  if (r) for (let k = 0; k < 2; k++) blur(im, w, h, r);
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const noise = (rnd() + rnd() - 1) * 22;
    for (let k = 0; k < 3; k++) data[i * 4 + k] = im[i * 3 + k] + noise;
    data[i * 4 + 3] = 255;
  }
  const off = () => (rnd() - 0.5) * 0.1; // up to 5% of a slot each way
  return { photo: { data, width: w, height: h }, corners: q.map(([x, y]) => project([x + off(), y + off()])), tilt: tiltOf(up) };
}
