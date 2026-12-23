// Reads a photo off the main thread: flattens the blueprint, cuts out its slots, recognises each.
import type { ShipType } from '../data/types';
import { align } from './align';
import { cornersOf, cutOut, homography, type Board, type Point, type Rgba } from './geometry';
import { onLarger } from './larger';
import { frameReader } from './live';
import { onFrame, readMarks, type Marks } from './marks';
import { readModel, readWithModel, type Model } from './model';
import { readSlots, type Reader } from './read';
import { recognise, type References, type SlotReading } from './recognise';
import { readTiles, type TilesFile } from './references';

export interface ReadRequest {
  id: number;
  /** What to read with; the model is used when there is one. */
  tiles: TilesFile | null;
  model: ArrayBuffer | null;
  photo: Rgba;
  corners: Point[];
  /** Move the corners onto the printed frame first. Not when the user has just corrected them. */
  snap: boolean;
  /** A frame of the live picture: only the slots are read, as fast as possible. */
  live?: { settled: number[] };
  /** The slots are known from the live picture: only line up the outline and look at the marks. */
  known?: SlotReading[];
  shipType: ShipType;
  board: Board;
  /** Blueprints with more slots, which the outline could lie on by mistake. */
  bigger: Board[];
  /** Per slot index. */
  candidates: (string | null)[][];
}
export interface PhotoReading {
  id: number;
  readings: SlotReading[];
  marks: Marks;
  corners: Point[];
  flat: Rgba;
  /** The outline seems to lie on part of a bigger ship's blueprint. */
  larger: boolean;
}
export type ReadResponse = { id: number; live: SlotReading[]; ms: number } | PhotoReading | { id: number; error: string };

const FLAT = 110; // pixels per slot in the picture shown beside the result
let refs: References | null = null, model: Model | null = null;
const readFrame = frameReader();

/** The outline lined up, unless it was closer to the printed frame before. */
function nearest(photo: Rgba, board: Board, placed: Point[]): Point[] {
  const moved = align(photo, board, placed), on = (c: Point[]) => onFrame(photo, homography(cornersOf(board), c)!, board);
  return moved !== placed && on(moved) > on(placed) ? moved : placed;
}

self.onmessage = (e: MessageEvent<ReadRequest>) => {
  const { id, photo, board, shipType, candidates } = e.data;
  const reply = (r: ReadResponse) => self.postMessage(r);
  const began = performance.now();
  try {
    if (e.data.model) model ??= readModel(e.data.model);
    if (e.data.tiles) refs ??= readTiles(e.data.tiles);
    const reader: Reader | null = model ? (crops) => readWithModel(crops, model!) : refs && ((crops) => recognise(crops, refs!));
    if (!reader) throw new Error('The tile data can’t be read.');
    if (e.data.live) return reply({ id, live: readFrame(photo, board, e.data.corners, candidates, reader, e.data.live.settled), ms: Math.round(performance.now() - began) });
    const { readings, corners } = e.data.known ? { readings: e.data.known, corners: nearest(photo, board, e.data.corners) } : readSlots(photo, board, e.data.corners, candidates, reader, e.data.snap);
    const h = homography(cornersOf(board), corners)!;
    // Any part can lie on the bigger ship, so the model picks from all it knows.
    const larger = !!model && onLarger(photo, board, corners, e.data.bigger, model.names.map((n) => (n === 'empty' ? null : n)), reader);
    reply({ id, readings, larger, marks: readMarks(photo, h, board, shipType), corners, flat: cutOut(photo, h, 0, 0, board.w, board.h, Math.round(board.w * FLAT), Math.round(board.h * FLAT)) });
  } catch (err) {
    reply({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
