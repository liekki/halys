// Reading the live camera picture: many quick readings, trusted once they keep agreeing. Reflections move
// as the phone does, so a slot lost in one frame is often clear in the next.
import type { Board, Point, Rgba } from './geometry';
import { readSlots, type Reader } from './read';
import type { SlotReading } from './recognise';

/** Frames remembered. Older ones may show another blueprint. */
const KEPT = 12;
/** A slot is settled once its latest this many sure readings, over at least this long (ms), name the same part. */
const AGREE = 3, SPAN = 400;
/** Two readings do when both are at least this sure. */
const VERY_SURE = 0.9, SPAN_TWO = 200;

export interface Votes {
  add: (readings: SlotReading[], at: number) => void;
  settled: () => SlotReading[];
  frames: () => number;
}

export function votes(): Votes {
  let kept: { at: number; readings: SlotReading[] }[] = [], frames = 0;
  return {
    add: (readings, at) => {
      frames++;
      kept = [...kept, { at, readings }].slice(-KEPT);
    },
    settled: () => {
      const bySlot = new Map<number, { at: number; r: SlotReading }[]>();
      for (const { at, readings } of kept) for (const r of readings) if (r.sure) bySlot.set(r.slot, [...(bySlot.get(r.slot) ?? []), { at, r }]);
      return [...bySlot.values()].flatMap((v) => {
        // Only the latest run counts: what was seen while still aiming shouldn't hold a slot back.
        const last = v[v.length - 1], from = v.findLastIndex((x) => x.r.part !== last.r.part) + 1;
        const run = v.slice(from), span = last.at - run[0].at, two = run.slice(-2);
        return (run.length >= AGREE && span >= SPAN) || (two.length === 2 && span >= SPAN_TWO && two.every((x) => x.r.fit >= VERY_SURE)) ? [last.r] : [];
      });
    },
    frames: () => frames,
  };
}

/** Every this many frames all slots are read, and the outline lined up if any is unsure. That takes several times longer than a reading. */
const FULL_EVERY = 3;

/**
 * Reads frame after frame; the frames between full ones only read the slots not `settled` yet. How far a
 * full one had to move the outline onto the printed frame is kept for the next, as someone holding a
 * phone stays about as far off.
 */
export function frameReader() {
  let shift: Point[] | null = null, since = FULL_EVERY;
  return (photo: Rgba, board: Board, placed: Point[], candidates: (string | null)[][], reader: Reader, settled: number[]): SlotReading[] => {
    const wanted = board.slots.filter((s) => !settled.includes(s.slot)), full = ++since >= FULL_EVERY || !wanted.length;
    if (!full) return readSlots(photo, { ...board, slots: wanted }, shift ? placed.map(([x, y], i): Point => [x + shift![i][0], y + shift![i][1]]) : placed, candidates, reader, false).readings;
    since = 0;
    const { readings, corners } = readSlots(photo, board, placed, candidates, reader, true, true);
    shift = corners === placed ? null : corners.map(([x, y], i): Point => [x - placed[i][0], y - placed[i][1]]);
    return readings;
  };
}

/** What the photo says, helped by what the live picture had settled: that fills in unsure slots, and a disagreement is to be checked. */
export function withSettled(photo: SlotReading[], settled: SlotReading[]): SlotReading[] {
  return photo.map((r) => {
    const s = settled.find((x) => x.slot === r.slot);
    if (!s) return r;
    if (s.part === r.part) return { ...r, sure: true };
    return r.sure ? { ...r, sure: false, runnerUp: s.part } : { ...s, runnerUp: r.part };
  });
}
