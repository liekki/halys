// Reads a photo off the main thread: flattens the blueprint, cuts out its slots, recognises each.
import type { ShipType } from '../data/types';
import { cornersOf, cutOut, homography, type Board, type Point, type Rgba } from './geometry';
import { readMarks, type Marks } from './marks';
import { readSlots } from './read';
import type { References, SlotReading } from './recognise';
import { readTiles, type TilesFile } from './references';

export interface ReadRequest {
  id: number;
  tiles: TilesFile;
  photo: Rgba;
  corners: Point[];
  /** Move the corners onto the printed frame first. Not when the user has just corrected them. */
  snap: boolean;
  shipType: ShipType;
  board: Board;
  /** Per slot index. */
  candidates: (string | null)[][];
}
export type ReadResponse = { id: number; readings: SlotReading[]; marks: Marks; corners: Point[]; flat: Rgba } | { id: number; error: string };

const FLAT = 110; // pixels per slot in the picture shown beside the result
let refs: References | null = null;

self.onmessage = (e: MessageEvent<ReadRequest>) => {
  const { id, tiles, photo, board, shipType, candidates } = e.data;
  const reply = (r: ReadResponse) => self.postMessage(r);
  try {
    refs ??= readTiles(tiles);
    if (!refs) throw new Error('The tile data can’t be read.');
    const { readings, corners } = readSlots(photo, board, e.data.corners, candidates, refs, e.data.snap);
    const h = homography(cornersOf(board), corners)!;
    reply({ id, readings, marks: readMarks(photo, h, board, shipType), corners, flat: cutOut(photo, h, 0, 0, board.w, board.h, Math.round(board.w * FLAT), Math.round(board.h * FLAT)) });
  } catch (err) {
    reply({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
