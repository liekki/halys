// Reads a photo off the main thread: flattens the blueprint, cuts out its slots, recognises each.
import type { ShipType } from '../data/types';
import { cornersOf, cutOut, homography, type Board, type Point, type Rgba } from './geometry';
import { readMarks, type Marks } from './marks';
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
  live?: boolean;
  shipType: ShipType;
  board: Board;
  /** Per slot index. */
  candidates: (string | null)[][];
}
export type ReadResponse = { id: number; live: SlotReading[] } | { id: number; readings: SlotReading[]; marks: Marks; corners: Point[]; flat: Rgba; compared?: SlotReading[] } | { id: number; error: string };

const FLAT = 110; // pixels per slot in the picture shown beside the result
let refs: References | null = null, model: Model | null = null;

self.onmessage = (e: MessageEvent<ReadRequest>) => {
  const { id, photo, board, shipType, candidates } = e.data;
  const reply = (r: ReadResponse) => self.postMessage(r);
  try {
    if (e.data.model) model ??= readModel(e.data.model);
    if (e.data.tiles) refs ??= readTiles(e.data.tiles);
    const compare: Reader | null = refs && ((crops) => recognise(crops, refs!)), reader: Reader | null = model ? (crops) => readWithModel(crops, model!) : compare;
    if (!reader) throw new Error('The tile data can’t be read.');
    if (e.data.live) return reply({ id, live: readSlots(photo, board, e.data.corners, candidates, reader, true, true).readings });
    const { readings, corners } = readSlots(photo, board, e.data.corners, candidates, reader, e.data.snap);
    const h = homography(cornersOf(board), corners)!;
    // In development both ways of reading are saved with a scan, to compare them on real photos.
    const compared = import.meta.env.DEV && model && compare ? readSlots(photo, board, e.data.corners, candidates, compare, e.data.snap).readings : undefined;
    reply({ id, readings, marks: readMarks(photo, h, board, shipType), corners, compared, flat: cutOut(photo, h, 0, 0, board.w, board.h, Math.round(board.w * FLAT), Math.round(board.h * FLAT)) });
  } catch (err) {
    reply({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
