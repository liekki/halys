// Reads a photo off the main thread: flattens the blueprint, cuts out its slots, recognises each.
import { cornersOf, cutOut, cutSlot, homography, type Board, type Point, type Rgba } from './geometry';
import { recognise, type References, type SlotReading } from './recognise';
import { readTiles, type TilesFile } from './references';

export interface ReadRequest {
  id: number;
  tiles: TilesFile;
  photo: Rgba;
  corners: Point[];
  board: Board;
  /** Per slot index. */
  candidates: (string | null)[][];
}
export type ReadResponse = { id: number; readings: SlotReading[]; flat: Rgba } | { id: number; error: string };

const FLAT = 110; // pixels per slot in the picture shown beside the result
let refs: References | null = null;

self.onmessage = (e: MessageEvent<ReadRequest>) => {
  const { id, tiles, photo, corners, board, candidates } = e.data;
  const reply = (r: ReadResponse) => self.postMessage(r);
  try {
    refs ??= readTiles(tiles);
    const h = homography(cornersOf(board), corners);
    if (!refs || !h) throw new Error(refs ? 'The corners don’t form a blueprint.' : 'The tile data can’t be read.');
    const readings = recognise(board.slots.map((s) => ({ slot: s.slot, image: cutSlot(photo, h, s.x, s.y), candidates: candidates[s.slot] })), refs);
    reply({ id, readings, flat: cutOut(photo, h, 0, 0, board.w, board.h, Math.round(board.w * FLAT), Math.round(board.h * FLAT)) });
  } catch (err) {
    reply({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
