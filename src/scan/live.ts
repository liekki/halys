// Reading the live camera picture: many quick readings, trusted once they keep agreeing. Reflections move
// as the phone does, so a slot lost in one frame is often clear in the next.
import type { SlotReading } from './recognise';

/** Frames remembered. Older ones may show another blueprint. */
const KEPT = 12;
/** A slot is settled once this many frames, over at least this long (ms), were sure of the same part. */
const AGREE = 3, SPAN = 500;

export interface Votes {
  add: (readings: SlotReading[], at: number) => void;
  /** The slots all remembered frames agree on. */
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
      return [...bySlot.values()].filter((v) => v.length >= AGREE && v[v.length - 1].at - v[0].at >= SPAN && v.every((x) => x.r.part === v[0].r.part)).map((v) => v[v.length - 1].r);
    },
    frames: () => frames,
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
