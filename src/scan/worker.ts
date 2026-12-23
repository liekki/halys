// The scanner's work off the main thread. Several of these run at once (src/ui/scan/crew.ts), so that
// reading the live picture never waits for the slower jobs.
import type { ShipType } from '../data/types';
import { align } from './align';
import { cornersOf, cutOut, homography, type Board, type Point, type Rgba } from './geometry';
import { onLarger } from './larger';
import { readFrame } from './live';
import { onFrame, readMarks, type Marks } from './marks';
import { classify, readModel, readWithModel, type Model } from './model';
import { readSlots, type Reader } from './read';
import { recognise, type References, type SlotReading } from './recognise';
import { readTiles, type TilesFile } from './references';

/** A picture to read, or a frame still to be scaled to `width` × `height`, which is done here as it takes long. */
export type Frame = Rgba | { bitmap: ImageBitmap; width: number; height: number };

interface Placed {
  board: Board;
  corners: Point[];
}
export interface Jobs {
  /** What to read with; the model is used when there is one. Sent once, before anything else. */
  setup: { ask: { tiles: TilesFile | null; model: ArrayBuffer | null }; answer: null };
  /** Reads the `wanted` slots of a live frame, each by the outline that makes it surest. */
  frame: { ask: { frame: Frame; board: Board; outlines: Point[][]; wanted: number[]; candidates: (string | null)[][] }; answer: { readings: SlotReading[]; ms: number } };
  /** The last live frame, and its blueprint straightened. */
  keep: { ask: Placed; answer: { photo: Rgba; flat: Rgba } };
  /** The outline moved onto the printed frame. */
  align: { ask: Placed & { frame: Frame }; answer: Point[] };
  /** Whether any of the outlines lies on part of one of the `bigger` blueprints. */
  larger: { ask: { frame: Frame; board: Board; outlines: Point[][]; bigger: Board[] }; answer: boolean };
  /** The marks beside the blueprint, seen by any of the outlines. */
  marks: { ask: { photo: Rgba; board: Board; outlines: Point[][]; shipType: ShipType }; answer: Marks };
  /** For a photo whose slots are known: the outline lined up, and all that shows. `held`: as it was held. */
  finish: { ask: Placed & { photo: Rgba; held: Point[]; bigger: Board[]; shipType: ShipType }; answer: Omit<PhotoReading, 'readings'> };
  /** Everything about a photo. `snap`: move the corners onto the printed frame first; not when the user has just corrected them. */
  photo: { ask: Placed & { photo: Rgba; snap: boolean; bigger: Board[]; shipType: ShipType; candidates: (string | null)[][] }; answer: PhotoReading };
}
export interface PhotoReading {
  readings: SlotReading[];
  marks: Marks;
  corners: Point[];
  flat: Rgba;
  /** The outline seems to lie on part of a bigger ship's blueprint. */
  larger: boolean;
}
export type Job = { [K in keyof Jobs]: { id: number; job: K; ask: Jobs[K]['ask'] } }[keyof Jobs];
export type Answer = { id: number; answer: unknown } | { id: number; error: string };

const FLAT = 110; // pixels per slot in the picture shown beside the result
let refs: References | null = null, model: Model | null = null, last: Rgba | null = null, canvas: OffscreenCanvas | null = null;

function pixels(f: Frame): Rgba {
  if (!('bitmap' in f)) return f;
  if (canvas?.width !== f.width || canvas.height !== f.height) canvas = new OffscreenCanvas(f.width, f.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(f.bitmap, 0, 0, f.width, f.height);
  f.bitmap.close();
  return { data: ctx.getImageData(0, 0, f.width, f.height).data, width: f.width, height: f.height };
}
const straighten = (photo: Rgba, { board, corners }: Placed) => {
  const h = homography(cornersOf(board), corners);
  if (!h) throw new Error('The corners don’t form a blueprint.');
  return cutOut(photo, h, 0, 0, board.w, board.h, Math.round(board.w * FLAT), Math.round(board.h * FLAT));
};
const marksOf = (photo: Rgba, board: Board, outlines: Point[][], shipType: ShipType) => readMarks(photo, outlines.map((c) => homography(cornersOf(board), c)).filter((h) => h !== null), board, shipType);

function reader(): Reader {
  if (model) return (crops) => readWithModel(crops, model!);
  if (refs) return (crops) => recognise(crops, refs!);
  throw new Error('The tile data can’t be read.');
}
/** Any part can lie on the bigger ship, so the model picks from all it knows. */
const isLarger = (photo: Rgba, { board, corners }: Placed, bigger: Board[]) => !!model && onLarger(photo, board, corners, bigger, model.names.map((n) => (n === 'empty' ? null : n)), reader());

function work(j: Job): Jobs[keyof Jobs]['answer'] {
  switch (j.job) {
    case 'setup':
      if (j.ask.model) model = readModel(j.ask.model);
      if (j.ask.tiles) refs = readTiles(j.ask.tiles);
      // The first few runs of any code are slow: get them over with while the camera opens.
      if (model) for (let i = 0; i < 6; i++) classify({ data: new Uint8ClampedArray(136 * 136 * 4), width: 136, height: 136 }, model, [null]);
      return null;
    case 'frame': {
      const began = performance.now(), { board, outlines, wanted, candidates } = j.ask;
      last = pixels(j.ask.frame);
      return { readings: readFrame(last, board, outlines, wanted, candidates, reader()), ms: Math.round(performance.now() - began) };
    }
    case 'keep':
      if (!last) throw new Error('No picture was kept.');
      return { photo: last, flat: straighten(last, j.ask) };
    case 'align':
      return align(pixels(j.ask.frame), j.ask.board, j.ask.corners);
    case 'larger': {
      const { board, outlines, bigger } = j.ask, photo = pixels(j.ask.frame);
      return outlines.some((corners) => isLarger(photo, { board, corners }, bigger));
    }
    case 'marks':
      return marksOf(j.ask.photo, j.ask.board, j.ask.outlines, j.ask.shipType);
    case 'finish': {
      const { photo, board, corners: placed } = j.ask, moved = align(photo, board, placed);
      const on = (c: Point[]) => onFrame(photo, homography(cornersOf(board), c)!, board);
      const at = { board, corners: moved !== placed && on(moved) > on(placed) ? moved : placed };
      return { corners: at.corners, larger: isLarger(photo, at, j.ask.bigger), marks: marksOf(photo, board, [moved, placed, j.ask.held], j.ask.shipType), flat: straighten(photo, at) };
    }
    case 'photo': {
      const { photo, board, candidates, snap, bigger, shipType } = j.ask, { readings, corners } = readSlots(photo, board, j.ask.corners, candidates, reader(), snap), at = { board, corners };
      return { readings, corners, larger: isLarger(photo, at, bigger), marks: marksOf(photo, board, [corners, j.ask.corners], shipType), flat: straighten(photo, at) };
    }
  }
}

self.onmessage = (e: MessageEvent<Job>) => {
  const { id } = e.data;
  try {
    self.postMessage({ id, answer: work(e.data) } satisfies Answer);
  } catch (err) {
    self.postMessage({ id, error: err instanceof Error ? err.message : String(err) } satisfies Answer);
  }
};
