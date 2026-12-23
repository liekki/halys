// Whether the outline lies on a bigger ship's blueprint: part of one can look just like a smaller ship's.
// Then parts show where the bigger ship has slots and the outline has none. Tiles cover the printed
// borders, so the parts are looked for and not the lines.
import { cornersOf, cutSlot, homography, type Board, type Point, type Rgba } from './geometry';
import type { Reader } from './read';
import type { SlotReading } from './recognise';

/** Slots nearer than this (in slots) to one of the outline's are the same slot. */
const SAME = 0.62;

/** Where the bigger ship's other slots would be, for each way the outline fits in it. */
export function extraSlots(board: Board, bigger: Board): [number, number][][] {
  const ways = new Map<string, [number, number][]>(), near = (a: { x: number; y: number }, x: number, y: number) => Math.hypot(a.x - x, a.y - y) < SAME;
  for (const a of board.slots)
    for (const b of bigger.slots) {
      const dx = a.x - b.x, dy = a.y - b.y;
      if (!board.slots.every((s) => bigger.slots.some((t) => near(s, t.x + dx, t.y + dy)))) continue;
      ways.set(`${dx.toFixed(1)} ${dy.toFixed(1)}`, bigger.slots.filter((t) => !board.slots.some((s) => near(s, t.x + dx, t.y + dy))).map((t) => [t.x + dx, t.y + dy]));
    }
  const all = [...ways.values()].filter((w) => w.length);
  // On a board turned a little, one side of the outline can lie a slot higher than the other: then the
  // other slots are above it on one side and below it on the other.
  const beside = all.filter((w) => w.every(([x]) => board.slots.some((s) => Math.abs(s.x - x) < 0.1)) && new Set(w.map(([x]) => x)).size === w.length);
  const key = (w: [number, number][]) => w.map((at) => at.map((v) => v.toFixed(1))).sort().join(' '), seen = new Set(all.map(key));
  for (const a of beside)
    for (const b of beside)
      a.forEach((from, i) => {
        const to = b.find(([x]) => Math.abs(x - from[0]) < 0.1), mixed = to && a.map((at, j) => (j === i ? to : at));
        if (!mixed || seen.has(key(mixed))) return;
        seen.add(key(mixed));
        all.push(mixed);
      });
  return all;
}

/** Where else to look for a part when the outline is held crooked or off, nearest first. */
const ABOUT = [[0, 0], [0, -0.2], [0, 0.2], [-0.25, 0], [0, -0.4], [0, 0.4], [-0.25, -0.4]];

/**
 * Whether the outline lies on part of one of the `bigger` blueprints: its other slots can all be read, at
 * least half of them as parts (blueprints have an empty slot); or, `search`ing around each place, a part
 * shows in both of the two slots that the next bigger ship has more. One alone proves nothing: beside
 * real Interceptors print was taken for a part.
 */
export function onLarger(photo: Rgba, board: Board, corners: Point[], bigger: Board[], parts: (string | null)[], reader: Reader, search = true): boolean {
  const h = homography(cornersOf(board), corners);
  if (!h) return false;
  // The ways share places, and most are ruled out by the first one, so each is read once and only if needed.
  const known = new Map<string, SlotReading>(), found = new Map<string, boolean>(), keyOf = (x: number, y: number) => `${x.toFixed(2)} ${y.toFixed(2)}`;
  const at = (x: number, y: number) => {
    const key = keyOf(x, y);
    if (!known.has(key)) known.set(key, reader([{ slot: 0, image: cutSlot(photo, h, x, y), candidates: parts }])[0]);
    return known.get(key)!;
  };
  const ways = bigger.flatMap((b) => extraSlots(board, b));
  const exact = ways.some((extra) => {
    let empty = 0;
    return extra.every(([x, y]) => {
      const r = at(x, y);
      empty += +(r.sure && !r.part);
      return r.sure && empty <= extra.length / 2;
    });
  });
  if (exact || !search) return exact;
  // Off its place, the search can see the tile in the outline's own nearest slots again.
  const hasPart = ([x, y]: [number, number]) => {
    const key = keyOf(x, y);
    if (!found.has(key)) {
      const own = board.slots.filter((s) => Math.hypot(s.x - x, s.y - y) < 1.3).map((s) => at(s.x, s.y).part);
      found.set(key, ABOUT.some(([dx, dy]) => {
        const r = at(x + dx, y + dy);
        return r.sure && r.part !== null && !own.includes(r.part);
      }));
    }
    return found.get(key)!;
  };
  // Only above and below the outline: further to the side other blueprints are printed.
  const inColumn = ([x]: [number, number]) => board.slots.some((s) => Math.abs(s.x - x) < 0.1);
  return ways.some((extra) => extra.length === 2 && extra.every(inColumn) && extra.every(hasPart));
}
