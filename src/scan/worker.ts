// The scanner's work off the main thread. Several of these run at once (src/ui/scan/crew.ts), so that
// reading the live picture never waits for the slower jobs.
import type { ShipType } from '../data/types';
import { align } from './align';
import { cornersOf, homography, type Board, type Point, type Rgba } from './geometry';
import { onLarger } from './larger';
import { readFrame } from './live';
import { onFrame, readMarks, type Marks } from './marks';
import { follower } from './motion';
import { classify, readModel, readWithModel, type Model } from './model';
import { readSlots, type Reader } from './read';
import { placeOf, readStrip, type Strip } from './strip';
import { recognise, type References, type SlotReading } from './recognise';
import { readTiles, type TilesFile } from './references';

/** A picture to read, or a frame still to be scaled to `width` × `height`, which is done here as it takes long. */
export type Frame = Rgba | { bitmap: ImageBitmap; width: number; height: number };

interface Placed {
  board: Board;
  corners: Point[];
}
export interface Jobs {
  /** What to read with; the models are used when there are any. Sent once, before anything else. */
  setup: { ask: { tiles: TilesFile | null; model: ArrayBuffer | null; species: ArrayBuffer | null }; answer: null };
  /** Reads the `wanted` slots of a live frame, each by the outline that makes it surest. */
  frame: { ask: { frame: Frame; board: Board; outlines: Point[][]; wanted: number[]; candidates: (string | null)[][] }; answer: { readings: SlotReading[]; /** Where the picture is, in frame pixels: only good for comparing with other frames'. */ at: Point; ms: number } };
  /** The last live frame. */
  keep: { ask: null; answer: Rgba };
  /** The outline moved onto the printed frame. */
  align: { ask: Placed & { frame: Frame }; answer: Point[] };
  /** What the strip above the blueprint says, and whether the outline lies on another ship's: by that, or as part of one of the `bigger` blueprints. */
  ship: { ask: { frame: Frame; board: Board; outlines: Point[][]; bigger: Board[]; shipType: ShipType }; answer: ShipCheck };
  /** The marks beside the blueprint, seen by any of the outlines. */
  marks: { ask: { photo: Rgba; board: Board; outlines: Point[][]; shipType: ShipType }; answer: Marks };
  /** For a photo whose slots are known: the outline lined up, and all that shows. `held`: as it was held. */
  finish: { ask: Placed & { photo: Rgba; held: Point[]; bigger: Board[]; shipType: ShipType }; answer: Omit<PhotoReading, 'readings'> };
  /** Everything about a photo. `snap`: move the corners onto the printed frame first; not when the user has just corrected them. */
  photo: { ask: Placed & { photo: Rgba; snap: boolean; bigger: Board[]; shipType: ShipType; candidates: (string | null)[][] }; answer: PhotoReading };
}
export interface ShipCheck {
  wrong: boolean;
  /** Whether the outline lies on the ship or beside it; null = can't tell. */
  place: 'on' | 'beside' | null;
  strip: Strip;
}
export interface PhotoReading {
  readings: SlotReading[];
  marks: Marks;
  corners: Point[];
  /** The outline seems to lie on another ship's blueprint. */
  larger: boolean;
}
export type Job = { [K in keyof Jobs]: { id: number; job: K; ask: Jobs[K]['ask'] } }[keyof Jobs];
export type Answer = { id: number; answer: unknown } | { id: number; error: string };

let refs: References | null = null, model: Model | null = null, strips: Model | null = null, last: Rgba | null = null, canvas: OffscreenCanvas | null = null;
const follow = follower();

function pixels(f: Frame): Rgba {
  if (!('bitmap' in f)) return f;
  if (canvas?.width !== f.width || canvas.height !== f.height) canvas = new OffscreenCanvas(f.width, f.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(f.bitmap, 0, 0, f.width, f.height);
  f.bitmap.close();
  return { data: ctx.getImageData(0, 0, f.width, f.height).data, width: f.width, height: f.height };
}
const placedBy = (board: Board, outlines: Point[][]) => outlines.map((c) => homography(cornersOf(board), c)).filter((h) => h !== null);
const stripOf = (photo: Rgba, board: Board, outlines: Point[][]): Strip => (strips ? readStrip(photo, placedBy(board, outlines), strips) : { species: null, ship: null, guess: null });
const marksOf = (photo: Rgba, board: Board, outlines: Point[][], shipType: ShipType, strip: Strip): Marks => ({ ...readMarks(photo, placedBy(board, outlines), board, shipType), named: strip.species });

function reader(): Reader {
  if (model) return (crops) => readWithModel(crops, model!);
  if (refs) return (crops) => recognise(crops, refs!);
  throw new Error('The tile data can’t be read.');
}
/** Searching takes long, so only the first outline, the best placed, is searched around. Any part can lie on the bigger ship, so the model picks from all it knows. */
const isLarger = (photo: Rgba, board: Board, outlines: Point[][], bigger: Board[]) => !!model && outlines.some((c, i) => onLarger(photo, board, c, bigger, model!.names.map((n) => (n === 'empty' ? null : n)), reader(), i === 0));

function work(j: Job): Jobs[keyof Jobs]['answer'] {
  switch (j.job) {
    case 'setup':
      if (j.ask.model) model = readModel(j.ask.model);
      if (j.ask.species) strips = readModel(j.ask.species);
      if (j.ask.tiles) refs = readTiles(j.ask.tiles);
      // The first few runs of any code are slow: get them over with while the camera opens.
      if (model) for (let i = 0; i < 6; i++) classify({ data: new Uint8ClampedArray(136 * 136 * 4), width: 136, height: 136 }, model, [null]);
      return null;
    case 'frame': {
      const began = performance.now(), { board, outlines, wanted, candidates } = j.ask;
      last = pixels(j.ask.frame);
      return { readings: readFrame(last, board, outlines, wanted, candidates, reader()), at: follow(last), ms: Math.round(performance.now() - began) };
    }
    case 'keep':
      if (!last) throw new Error('No picture was kept.');
      return last;
    case 'align':
      return align(pixels(j.ask.frame), j.ask.board, j.ask.corners);
    case 'ship': {
      const { board, outlines, bigger, shipType } = j.ask, photo = pixels(j.ask.frame), strip = stripOf(photo, board, outlines);
      if (strip.ship && strip.ship !== shipType) return { wrong: true, place: null, strip };
      // Without the strip's model there is nothing to tell the place by.
      const place = strips ? placeOf(photo, placedBy(board, outlines), shipType, strips) : 'on';
      return { wrong: !strip.ship && place !== 'beside' && isLarger(photo, board, outlines, bigger), place, strip };
    }
    case 'marks':
      return marksOf(j.ask.photo, j.ask.board, j.ask.outlines, j.ask.shipType, stripOf(j.ask.photo, j.ask.board, j.ask.outlines));
    case 'finish': {
      const { photo, board, corners: placed } = j.ask, moved = align(photo, board, placed);
      const on = (c: Point[]) => onFrame(photo, homography(cornersOf(board), c)!, board);
      const corners = moved !== placed && on(moved) > on(placed) ? moved : placed;
      const outlines = [moved, placed, j.ask.held], strip = stripOf(photo, board, outlines);
      return { corners, larger: strip.ship ? strip.ship !== j.ask.shipType : isLarger(photo, board, [corners, j.ask.held], j.ask.bigger), marks: marksOf(photo, board, outlines, j.ask.shipType, strip) };
    }
    case 'photo': {
      const { photo, board, candidates, snap, bigger, shipType } = j.ask, { readings, corners } = readSlots(photo, board, j.ask.corners, candidates, reader(), snap);
      const outlines = [corners, j.ask.corners], strip = stripOf(photo, board, outlines);
      return { readings, corners, larger: strip.ship ? strip.ship !== shipType : isLarger(photo, board, outlines, bigger), marks: marksOf(photo, board, outlines, shipType, strip) };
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
