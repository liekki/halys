// Which part lies in each slot: the slot's picture is compared with every part that could be there.
import { distinct, features, similarity, type Features } from './features.ts';
import { CROP, CROP_MARGIN, type Rgba } from './geometry.ts';

export interface References {
  /** Edges of the average tile. */
  mean: Float32Array;
  /** Known pictures of each part, less the average. */
  parts: Record<string, Features[]>;
}

export interface SlotCrop {
  slot: number;
  image: Rgba;
  /** Parts that could be here; null = the slot may be empty. */
  candidates: (string | null)[];
}

export interface SlotReading {
  slot: number;
  part: string | null;
  /** False: show the user this slot needs checking. */
  sure: boolean;
  runnerUp: string | null;
  /** How well the best part fits, up to 1. */
  fit: number;
}

// Set on artificial photos (tests/scanAccuracy.ts). An empty slot fits every part about equally badly.
const EMPTY_FIT = 0.43, EMPTY_LEAD = 0.07;
/** A slot with no bright print at all is surely empty; a reflection on it makes it unsure. */
const PLAIN = 0.18;
/** A sure reading fits well and clearly better than any other part. */
const GOOD = 0.5, LEAD = 0.08;

const SIDE = CROP / (1 + 2 * CROP_MARGIN);

/** How far the brightest print stands out from the slot's background, 0–1. */
export function contrast(im: Rgba): number {
  const v: number[] = [], m = Math.round(CROP * 0.17);
  for (let y = m; y < im.height - m; y++) for (let x = m; x < im.width - m; x++) {
    const o = (y * im.width + x) * 4;
    v.push(Math.max(im.data[o], im.data[o + 1], im.data[o + 2]));
  }
  v.sort((a, b) => a - b);
  const top = v[Math.floor(v.length * 0.97)], mid = v[Math.floor(v.length * 0.4)];
  return (top - mid) / (top + 20);
}

/** Best fit of each candidate, over small misplacements of the tile: first coarsely, then around the best. */
export function scores(im: Rgba, ids: string[], refs: References): { id: string; score: number }[] {
  const best = new Map(ids.map((id) => [id, { score: -1, dx: 0, dy: 0, scale: 1, turn: 0 }]));
  const tryAt = (dx: number, dy: number, scale: number, turn: number, only: string[]) => {
    const f = distinct(features(im, { x: CROP / 2 + dx, y: CROP / 2 + dy, side: SIDE * scale, turn }), refs.mean);
    for (const id of only) {
      const b = best.get(id)!;
      for (const r of refs.parts[id]) {
        const score = similarity(f, r);
        if (score > b.score) best.set(id, Object.assign(b, { score, dx, dy, scale, turn }));
      }
    }
  };
  for (const scale of [0.94, 1.02]) for (let dy = -6; dy <= 6; dy += 3) for (let dx = -6; dx <= 6; dx += 3) tryAt(dx, dy, scale, 0, ids);
  const ranked = () => [...best].map(([id, b]) => ({ id, ...b })).sort((a, b) => b.score - a.score);
  for (const { id, dx, dy, scale } of ranked().slice(0, 4))
    for (const turn of [-0.04, 0, 0.04]) for (let k = 0; k < 9; k++) tryAt(dx + ((k % 3) - 1) * 1.5, dy + (Math.floor(k / 3) - 1) * 1.5, scale, turn, [id]);
  return ranked().map(({ id, score }) => ({ id, score }));
}

export function recognise(crops: SlotCrop[], refs: References): SlotReading[] {
  return crops.map(({ slot, image, candidates }) => {
    const ids = candidates.filter((c): c is string => c !== null && !!refs.parts[c]);
    const [first, second] = scores(image, ids, refs), fit = first?.score ?? 0, lead = fit - (second?.score ?? 0);
    if (candidates.includes(null) && fit < EMPTY_FIT && lead < EMPTY_LEAD) return { slot, part: null, sure: contrast(image) < PLAIN, runnerUp: first?.id ?? null, fit };
    return { slot, part: first?.id ?? null, sure: fit >= GOOD && lead >= LEAD, runnerUp: second?.id ?? null, fit };
  });
}
