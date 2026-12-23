// Reading the live camera picture: many quick readings, trusted once they keep agreeing. Reflections move
// as the phone does, so a slot lost in one frame is often clear in the next.
import type { Board, Point, Rgba } from './geometry';
import { readSlots, type Reader } from './read';
import type { SlotReading } from './recognise';

/** Frames remembered. Older ones may show another blueprint. */
const KEPT = 12;
/** Frames whose readings are shown before they are settled. */
const RECENT = 4;
/** A slot is settled once its latest this many sure readings, over at least this long (ms), name the same part. */
const AGREE = 3, SPAN = 400;
/** Two readings do when both are at least this sure. */
const VERY_SURE = 0.9, SPAN_TWO = 200;
/** Readings count together only while the picture stays within this many slots: further off, a slot shows its neighbour's part. */
const STAYED = 0.4;
export const samePlace = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= STAYED;

export interface Votes {
  /** `place`: where the picture was, in slots. */
  add: (readings: SlotReading[], at: number, place?: Point) => void;
  settled: () => SlotReading[];
  /** Each slot's last sure reading of the latest few frames, settled or not. */
  latest: () => SlotReading[];
}

export function votes(): Votes {
  let kept: { at: number; readings: SlotReading[]; place: Point }[] = [];
  const here = () => kept.filter((f) => samePlace(f.place, kept[kept.length - 1].place));
  return {
    add: (readings, at, place = [0, 0]) => {
      kept = [...kept, { at, readings, place }].slice(-KEPT);
    },
    settled: () => {
      const bySlot = new Map<number, { at: number; r: SlotReading }[]>();
      for (const { at, readings } of here()) for (const r of readings) if (r.sure) bySlot.set(r.slot, [...(bySlot.get(r.slot) ?? []), { at, r }]);
      return [...bySlot.values()].flatMap((v) => {
        // Only the latest run counts: what was seen while still aiming shouldn't hold a slot back.
        const last = v[v.length - 1], from = v.findLastIndex((x) => x.r.part !== last.r.part) + 1;
        const run = v.slice(from), span = last.at - run[0].at, two = run.slice(-2);
        return (run.length >= AGREE && span >= SPAN) || (two.length === 2 && span >= SPAN_TWO && two.every((x) => x.r.fit >= VERY_SURE)) ? [last.r] : [];
      });
    },
    latest: () => [...new Map(here().slice(-RECENT).flatMap((f) => f.readings).filter((r) => r.sure).map((r) => [r.slot, r])).values()],
  };
}

/** Reads the `wanted` slots by the first outline; those still unsure by the next, keeping the surer reading. */
export function readFrame(photo: Rgba, board: Board, outlines: Point[][], wanted: number[], candidates: (string | null)[][], reader: Reader): SlotReading[] {
  let best: SlotReading[] = [];
  for (const corners of outlines) {
    const left = board.slots.filter((s) => wanted.includes(s.slot) && !best.some((r) => r.slot === s.slot && r.sure));
    if (!left.length) break;
    const { readings } = readSlots(photo, { ...board, slots: left }, corners, candidates, reader, false);
    const surer = (r: SlotReading) => !best.some((b) => b.slot === r.slot && !r.sure && b.fit >= r.fit);
    best = [...best.filter((b) => !readings.some((r) => r.slot === b.slot && surer(r))), ...readings.filter(surer)];
  }
  return best;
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
