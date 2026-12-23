// Which part lies in each slot: the slot's picture is compared with every part that could be there.
import { distinct, features, similarity, type Features } from './features.ts';
import { CROP, SLOT_PX, type Rgba } from './geometry.ts';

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
  /** Looks empty, but a reflection could be hiding a part. */
  hidden?: boolean;
}

// Set on artificial photos (tests/scanAccuracy.ts) and the first real ones. An empty slot fits every part
// about equally badly, but so does a tile lost in a reflection, so an empty slot is never sure.
const EMPTY_FIT = 0.43, EMPTY_LEAD = 0.07;
/** A sure reading fits well and beats the next part clearly: outright, or for lookalikes by its share (leadShare). */
const GOOD = 0.5, LEAD = 0.12, SHARE = 0.2;

/** How far a tile may lie from its slot, in pixels, and the first search's step. */
const REACH = 24, STEP = 6;

export interface Score {
  id: string;
  score: number;
  /** The reference picture that fitted. */
  ref: Features;
}

/** Best fit of each candidate, wherever the tile lies near the slot: first coarsely, then closing in on the best. */
export function scores(im: Rgba, ids: string[], refs: References): Score[] {
  const best = new Map(ids.map((id) => [id, { score: -1, dx: 0, dy: 0, scale: 1, turn: 0, ref: refs.parts[id][0] }]));
  const tryAt = (dx: number, dy: number, scale: number, turn: number, only: string[]) => {
    const f = distinct(features(im, { x: CROP / 2 + dx, y: CROP / 2 + dy, side: SLOT_PX * scale, turn }), refs.mean);
    for (const id of only) {
      const b = best.get(id)!;
      for (const ref of refs.parts[id]) {
        const score = similarity(f, ref);
        if (score > b.score) best.set(id, Object.assign(b, { score, dx, dy, scale, turn, ref }));
      }
    }
  };
  for (let dy = -REACH; dy <= REACH; dy += STEP) for (let dx = -REACH; dx <= REACH; dx += STEP) tryAt(dx, dy, 0.98, 0, ids);
  const ranked = () => [...best].map(([id, b]) => ({ id, ...b })).sort((a, b) => b.score - a.score);
  // The leaders share their finds: rivals are only comparable when each is seen at its best place.
  for (const [n, step, grow, twist] of [[6, 3, 0.05, 0.06], [4, 1.5, 0.03, 0.03], [3, 0.8, 0.015, 0.015]]) {
    const top = ranked().slice(0, n), only = top.map((t) => t.id), seen = new Set<string>();
    for (const { dx, dy, scale, turn } of top.slice(0, 3)) {
      const key = [dx, dy, scale, turn].join();
      if (seen.has(key)) continue;
      seen.add(key);
      for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) tryAt(dx + x * step, dy + y * step, scale, turn, only);
      for (const s of [-1, 1]) {
        tryAt(dx, dy, scale + s * grow, turn, only);
        tryAt(dx, dy, scale, turn + s * twist, only);
        tryAt(dx, dy, scale, turn + 2 * s * twist, only);
      }
    }
  }
  return ranked().map(({ id, score, ref }) => ({ id, score, ref }));
}

/**
 * The winner's lead as a share of how different the two parts look: about 1 when the picture is exactly
 * the winner, 0 when it is halfway. Lookalikes (Nuclear and Tachyon Source) never lead by much outright.
 */
export const leadShare = (first: Score, second: Score) => (first.score - second.score) / Math.max(0.05, 1 - similarity(first.ref, second.ref));

export function recognise(crops: SlotCrop[], refs: References): SlotReading[] {
  return crops.map(({ slot, image, candidates }) => {
    const ids = candidates.filter((c): c is string => c !== null && !!refs.parts[c]);
    const [first, second] = scores(image, ids, refs), fit = first?.score ?? 0, lead = fit - (second?.score ?? 0);
    if (candidates.includes(null) && fit < EMPTY_FIT && lead < EMPTY_LEAD) return { slot, part: null, sure: false, runnerUp: first?.id ?? null, fit };
    return { slot, part: first?.id ?? null, sure: fit >= GOOD && !!second && (lead >= LEAD || leadShare(first, second) >= SHARE), runnerUp: second?.id ?? null, fit };
  });
}
