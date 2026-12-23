// Reads every slot of a photographed blueprint, straightening the outline first if that helps.
import { align } from './align';
import { cornersOf, cutSlot, homography, type Board, type Point, type Rgba } from './geometry';
import type { SlotCrop, SlotReading } from './recognise';

/** Names the parts in slots' pictures: the trained model, or comparing with known pictures. */
export type Reader = (crops: SlotCrop[]) => SlotReading[];

/**
 * `snap`: also try the outline moved onto the printed frame, and keep whichever makes the slots look
 * more like known parts. The frame alone can mislead when tiles or reflections cover it.
 * `quick`: don't bother when every slot is sure already.
 */
export function readSlots(photo: Rgba, board: Board, placed: Point[], candidates: (string | null)[][], reader: Reader, snap: boolean, quick = false): { readings: SlotReading[]; corners: Point[] } {
  const read = (corners: Point[]) => {
    const h = homography(cornersOf(board), corners);
    if (!h) throw new Error('The corners don’t form a blueprint.');
    const readings = reader(board.slots.map((s) => ({ slot: s.slot, image: cutSlot(photo, h, s.x, s.y), candidates: candidates[s.slot] })));
    return { readings, corners, fit: readings.reduce((t, r) => t + r.fit, 0) };
  };
  const first = read(placed);
  if (quick && first.readings.every((r) => r.sure)) return first;
  const moved = snap ? align(photo, board, placed) : placed;
  if (moved === placed) return first;
  const second = read(moved);
  return second.fit > first.fit ? second : first;
}
