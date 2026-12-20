// Fleet formations, in fleet space: +x is the fleet's heading, z is sideways. Pure: no three.js.

/** Formation offsets [back, sideways] in ship lengths, by ship count. */
export const FORMATIONS: Record<number, [number, number][]> = {
  1: [[0, 0]],
  2: [[0, -0.62], [0.08, 0.62]], // line abreast
  3: [[0, 0], [0.75, -1.1], [0.75, 1.1]], // V
  4: [[0, -0.55], [0.1, 0.55], [0.8, -1.6], [0.9, 1.6]], // finger four: lead pair, wingmen stepped out wide
  5: [[0, 0], [0.45, -1.05], [0.45, 1.05], [0.9, -2.1], [0.9, 2.1]], // shallow wedge
  6: [[0, -0.55], [0.1, 0.55], [0.8, -1.6], [0.9, 1.6], [1.45, -0.55], [1.55, 0.55]], // finger four + trailing pair
  7: [[0, 0], [0.6, -1.1], [0.6, 1.1], [1.2, -2.2], [1.2, 2.2], [1.8, -0.55], [1.8, 0.55]], // wedge + trailing pair
  8: [[0, -0.55], [0.1, 0.55], [0.8, -1.6], [0.9, 1.6], [1.45, -0.55], [1.55, 0.55], [2.25, -1.6], [2.35, 1.6]], // two finger fours
};

/** Ships that don't move (Starbases, Orbitals) sit in a compact block: pair, triangle, 2×2 square. */
export const STATIC_FORMATIONS: Record<number, [number, number][]> = {
  1: [[0, 0]],
  2: [[0, -0.6], [0, 0.6]],
  3: [[0, -0.6], [0, 0.6], [1.0, 0]],
  4: [[0, -0.6], [0, 0.6], [1.0, -0.6], [1.0, 0.6]],
};

export function formation(n: number, len: number, still: boolean): [number, number][] {
  const table = still ? STATIC_FORMATIONS[Math.min(n, 4)] : FORMATIONS[Math.min(n, 8)];
  return table.map(([b, s]) => [b * len, s * len]);
}

export interface FleetGroup {
  key: string;
  count: number;
  initiative: number;
  /** Ship length in scene units. */
  len: number;
  /** Immobile (Starbase, Orbital): always the rearmost rank. */
  still: boolean;
}

export interface PlacedGroup {
  key: string;
  /** Squad origin in fleet space. */
  x: number;
  z: number;
  /** Ship positions relative to the squad origin. */
  ships: { x: number; z: number }[];
  wing: boolean;
}

/**
 * Ranks: fastest first; immobile ships always form the rearmost rank. One row per rank, except that
 * a rank with a single ship never trails straight behind another single-ship row (that reads as a
 * single-file column): it joins that row as a wing, a little further back. The lead row only takes a
 * wing if nothing follows.
 */
export function planRows(groups: FleetGroup[]): { group: FleetGroup; wing: boolean }[][] {
  const live = groups.filter((g) => g.count > 0);
  const rankKey = (g: FleetGroup) => (g.still ? -100 : g.initiative);
  const inits = [...new Set(live.map(rankKey))].sort((a, b) => b - a);
  const rows: { group: FleetGroup; wing: boolean }[][] = [];
  const ships = (gs: { group: FleetGroup }[]) => gs.reduce((t, g) => t + g.group.count, 0);
  inits.forEach((init, ri) => {
    const gs = live.filter((g) => rankKey(g) === init).map((group) => ({ group, wing: false }));
    const prev = rows[rows.length - 1];
    const last = ri === inits.length - 1;
    const mobile = !gs.some((g) => g.group.still) && prev && !prev.some((g) => g.group.still);
    if (mobile && ships(gs) === 1 && ships(prev) === 1 && (rows.length > 1 || last)) prev.push(...gs.map((g) => ({ ...g, wing: true })));
    else rows.push(gs);
  });
  return rows;
}

/** Lays a fleet out in fleet space: rows from the front (x = 0) backwards, groups side by side. */
export function layoutFleet(groups: FleetGroup[]): PlacedGroup[] {
  const out: PlacedGroup[] = [];
  let back = 0;
  for (const row of planRows(groups)) {
    let depth = 0;
    const built = row.map(({ group: g, wing }) => {
      let d = 0;
      let wMin = 0;
      let wMax = 0;
      const ships = formation(g.count, g.len, g.still).map(([bk, off]) => {
        const extra = wing ? 0.3 * g.len : 0;
        d = Math.max(d, bk + g.len + extra);
        wMin = Math.min(wMin, off - g.len * 0.45);
        wMax = Math.max(wMax, off + g.len * 0.45);
        return { x: -(g.len / 2 + bk + extra), z: off };
      });
      depth = Math.max(depth, d);
      return { g, wing, ships, w: wMax - wMin, c: (wMax + wMin) / 2 };
    });
    const total = built.reduce((t, b) => t + b.w, 0) + (built.length - 1) * 0.4;
    let z = -total / 2;
    for (const b of built) {
      out.push({ key: b.g.key, x: -back, z: z + b.w / 2 - b.c, ships: b.ships, wing: b.wing });
      z += b.w + 0.4;
    }
    back += depth + 0.3;
  }
  return out;
}
