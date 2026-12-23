// The scanner's trained model, run in plain JavaScript: a small convolutional network that names the part
// in a slot's picture. Trained by ml/train.py; the file is made by ml/export.py.
import type { Rgba } from './geometry';
import type { SlotCrop, SlotReading } from './recognise';

interface Layer {
  /** Channels in and out, and step. All kernels are 3×3 with a border of 1. */
  from: number;
  to: number;
  stride: number;
  weights: Float32Array;
  bias: Float32Array;
}

export interface Model {
  /** The answers, in order; the first is 'empty'. */
  names: string[];
  /** Side of the picture it reads. */
  size: number;
  layers: Layer[];
  head: { weights: Float32Array; bias: Float32Array };
}

/** File: header length (4 bytes), JSON header, then every number as a scaled byte with a 4-byte scale per output channel. */
export function readModel(file: ArrayBuffer): Model {
  const view = new DataView(file), n = view.getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(file, 4, n))) as { version: number; names: string[]; size: number; layers: [number, number, number][]; features: number };
  if (head.version !== 1) throw new Error('unknown model version');
  let at = 4 + n;
  const floats = (count: number) => Float32Array.from({ length: count }, (_, i) => view.getFloat32(at + i * 4, true));
  const block = (groups: number, each: number) => {
    const scale = floats(groups);
    at += groups * 4;
    const bias = floats(groups);
    at += groups * 4;
    const raw = new Int8Array(file, at, groups * each), weights = new Float32Array(groups * each);
    at += groups * each;
    for (let g = 0; g < groups; g++) for (let i = 0; i < each; i++) weights[g * each + i] = raw[g * each + i] * scale[g];
    return { weights, bias };
  };
  const layers = head.layers.map(([from, to, stride]) => ({ from, to, stride, ...block(to, from * 9) }));
  return { names: head.names, size: head.size, layers, head: block(head.names.length, head.features) };
}

/** 3×3 convolution, then everything below 0 cut off. */
function convolve(x: Float32Array, side: number, l: Layer): { x: Float32Array; side: number } {
  const S = Math.ceil(side / l.stride), P = side + 2, out = new Float32Array(l.to * S * S);
  const padded = new Float32Array(l.from * P * P);
  for (let c = 0; c < l.from; c++) for (let y = 0; y < side; y++) padded.set(x.subarray((c * side + y) * side, (c * side + y + 1) * side), (c * P + y + 1) * P + 1);
  for (let o = 0; o < l.to; o++) {
    const base = o * S * S;
    for (let c = 0; c < l.from; c++) {
      const k = (o * l.from + c) * 9, w = l.weights;
      const a = w[k], b = w[k + 1], d = w[k + 2], e = w[k + 3], f = w[k + 4], g = w[k + 5], h = w[k + 6], i = w[k + 7], j = w[k + 8];
      for (let y = 0; y < S; y++) {
        let p = (c * P + y * l.stride) * P, q = base + y * S;
        for (let n = 0; n < S; n++, p += l.stride, q++)
          out[q] += a * padded[p] + b * padded[p + 1] + d * padded[p + 2] + e * padded[p + P] + f * padded[p + P + 1] + g * padded[p + P + 2] + h * padded[p + 2 * P] + i * padded[p + 2 * P + 1] + j * padded[p + 2 * P + 2];
      }
    }
    for (let q = base; q < base + S * S; q++) out[q] = Math.max(0, out[q] + l.bias[o]);
  }
  return { x: out, side: S };
}

/** The slot's picture scaled to the model's size (averaging), relative to its own brightness and contrast. */
export function prepare(im: Rgba, size: number): Float32Array {
  const x = new Float32Array(3 * size * size), r = im.width / size;
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const x0 = i * r, x1 = x0 + r, y0 = j * r, y1 = y0 + r;
      for (let v = Math.floor(y0); v < Math.min(im.height, Math.ceil(y1)); v++)
        for (let u = Math.floor(x0); u < Math.min(im.width, Math.ceil(x1)); u++) {
          const share = ((Math.min(x1, u + 1) - Math.max(x0, u)) * (Math.min(y1, v + 1) - Math.max(y0, v))) / (r * r * 255);
          for (let k = 0; k < 3; k++) x[(k * size + j) * size + i] += im.data[(v * im.width + u) * 4 + k] * share;
        }
    }
  let mean = 0, dev = 0;
  for (const v of x) mean += v / x.length;
  for (const v of x) dev += (v - mean) ** 2 / (x.length - 1);
  const s = Math.sqrt(dev) + 0.03;
  return x.map((v) => (v - mean) / s);
}

/** How likely each of `among` (part ids, null = empty) is, most likely first; the chances add up to 1. */
export function classify(im: Rgba, model: Model, among: (string | null)[]): { part: string | null; chance: number }[] {
  let x = prepare(im, model.size), side = model.size;
  for (const l of model.layers) ({ x, side } = convolve(x, side, l));
  const channels = model.layers[model.layers.length - 1].to, half = side >> 1, pooled = new Float32Array(channels * half * half);
  for (let c = 0; c < channels; c++)
    for (let j = 0; j < half; j++)
      for (let i = 0; i < half; i++) {
        const p = (c * side + 2 * j) * side + 2 * i;
        pooled[(c * half + j) * half + i] = (x[p] + x[p + 1] + x[p + side] + x[p + side + 1]) / 4;
      }
  const found = among.flatMap((part) => {
    const n = model.names.indexOf(part ?? 'empty');
    if (n < 0) return [];
    let v = model.head.bias[n];
    for (let i = 0; i < pooled.length; i++) v += pooled[i] * model.head.weights[n * pooled.length + i];
    return [{ part, v }];
  });
  const top = Math.max(...found.map((f) => f.v)), sum = found.reduce((t, f) => t + Math.exp(f.v - top), 0);
  return found.map(({ part, v }) => ({ part, chance: Math.exp(v - top) / sum })).sort((a, b) => b.chance - a.chance);
}

/** Below this chance the user is asked to check the slot. */
const SURE = 0.8;

/** Whether a reflection has whitened so much of the slot that a part could be hidden there. Empty slots are dark. */
export function washedOut(im: Rgba): boolean {
  let white = 0, all = 0;
  for (let y = Math.floor(im.height * 0.22); y < im.height * 0.78; y += 2)
    for (let x = Math.floor(im.width * 0.22); x < im.width * 0.78; x += 2) {
      const i = (y * im.width + x) * 4;
      all++;
      white += +(Math.min(im.data[i], im.data[i + 1], im.data[i + 2]) > 215);
    }
  return white > all * 0.1;
}

/** Reads slots with the model; the same answers as `recognise` gives by comparing pictures. */
export function readWithModel(crops: SlotCrop[], model: Model): SlotReading[] {
  return crops.map(({ slot, image, candidates }) => {
    const [first, second] = classify(image, model, candidates);
    // What to offer when the slot can't be empty after all (checkSpecies) is a part, if there is one.
    const hidden = first?.part === null && washedOut(image);
    return { slot, part: first?.part ?? null, sure: (first?.chance ?? 0) >= SURE && !hidden, hidden, runnerUp: second?.part ?? null, fit: first?.chance ?? 0 };
  });
}
