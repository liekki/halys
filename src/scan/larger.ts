// Whether the outline lies on a bigger ship's blueprint: part of one can look just like a smaller ship's.
// Then parts show where the bigger ship has slots and the outline has none. Tiles cover the printed
// borders, so the parts are looked for and not the lines.
import { cornersOf, cutSlot, homography, type Board, type Point, type Rgba } from './geometry';
import type { Reader } from './read';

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

/** Whether the other slots of one of the `bigger` blueprints can all be read, at least half of them as parts (blueprints have an empty slot). */
export function onLarger(photo: Rgba, board: Board, corners: Point[], bigger: Board[], parts: (string | null)[], reader: Reader): boolean {
  const h = homography(cornersOf(board), corners);
  if (!h) return false;
  // The ways share places, and most are ruled out by the first one, so each is read once and only if needed.
  const known = new Map<string, 'part' | 'empty' | 'unsure'>();
  const at = (x: number, y: number) => {
    const key = `${x.toFixed(1)} ${y.toFixed(1)}`;
    if (!known.has(key)) {
      const [r] = reader([{ slot: 0, image: cutSlot(photo, h, x, y), candidates: parts }]);
      known.set(key, !r.sure ? 'unsure' : r.part ? 'part' : 'empty');
    }
    return known.get(key)!;
  };
  return bigger.some((b) =>
    extraSlots(board, b).some((extra) => {
      let empty = 0;
      return extra.every(([x, y]) => {
        const k = at(x, y);
        empty += +(k === 'empty');
        return k !== 'unsure' && empty <= extra.length / 2;
      });
    }),
  );
}
