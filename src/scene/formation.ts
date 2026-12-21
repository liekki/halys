// Fleet formations, in fleet space: +x is the fleet's heading, z is sideways. Pure: no three.js.

/**
 * Formation slots [back, sideways] in ship lengths. A group of n ships takes the first n, so adding a
 * ship never moves the others: a leader, a wedge widening to five, then a smaller wedge tucked behind.
 */
export const SLOTS: readonly (readonly [number, number])[] = [
  [0, 0],
  [0.5, -1.2],
  [0.5, 1.2],
  [1, -2.4],
  [1, 2.4],
  [1.35, 0],
  [1.85, -1.2],
  [1.85, 1.2],
];

/** Clear space between rows, in scene units. */
const ROW_GAP = 0.3;

export interface FleetGroup {
  key: string;
  count: number;
  /** Ship length in scene units. */
  len: number;
  /** Immobile (Starbase, Orbital, GCDS): always behind the ships that move. */
  still: boolean;
  /** Extra space in front of its row, in scene units. */
  clear?: number;
}

export interface PlacedGroup {
  key: string;
  /** Squad origin in fleet space. */
  x: number;
  z: number;
  /** Ship positions relative to the squad origin. */
  ships: { x: number; z: number }[];
}

/**
 * Lays a fleet out in fleet space, from the front (x = 0) backwards: one centred row per group,
 * smallest ships first, immobile ones last.
 */
export function layoutFleet(groups: FleetGroup[]): PlacedGroup[] {
  const rows = groups
    .filter((g) => g.count > 0)
    .sort((a, b) => Number(a.still) - Number(b.still) || a.len - b.len || a.key.localeCompare(b.key));
  let back = 0;
  return rows.map(({ key, count, len, clear = 0 }, i) => {
    if (i > 0) back += clear;
    const slots = SLOTS.slice(0, count);
    const sides = slots.map(([, side]) => side);
    const mid = (Math.min(...sides) + Math.max(...sides)) / 2;
    const placed = { key, x: -back, z: -mid * len, ships: slots.map(([b, side]) => ({ x: -(b + 0.5) * len, z: side * len })) };
    back += (Math.max(...slots.map(([b]) => b)) + 1) * len + ROW_GAP;
    return placed;
  });
}
